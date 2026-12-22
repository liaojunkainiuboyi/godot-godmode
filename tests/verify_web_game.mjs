// Check an actual exported game's unchanged WASM and PCK in a dedicated Chrome CLI profile.
// The copied HTML holds a passive resource while the normal Godot startup promise resolves.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {Client} from './testkit.mjs';
import {unique,exec,sha,receipt,under} from '../lib/studio/util.mjs';
const [project,entry,dir,report]=process.argv.slice(2);
assert([project,entry,dir,report].every(path.isAbsolute)&&!under(project,dir)&&!under(project,report)&&!fs.existsSync(report));
const browser=process.env.GP_TEST_WEB_BROWSER;
assert(browser&&path.isAbsolute(browser)&&fs.existsSync(browser));
const client=new Client(project);
const test=unique(dir,'browser');
const r={ok:false,started:new Date().toISOString(),entry,test,checks:[]};
const ok=(name,value)=>{assert(value,name);r.checks.push(name);console.log(name)};
const preview=(action,args={})=>client.call('build',{op:'preview',options:{action,...args},timeout:120000});
const nonce=randomBytes(22).toString('hex'),requests=new Set();
const done=()=>{for(const res of requests)res.end();requests.clear()};
const ready=http.createServer((req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
 if(req.method==='GET'&&req.url==='/hold/'+nonce){
  res.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});
  if(!r.presented){requests.add(res);return}
 }
 if(req.method==='GET'&&req.url==='/frames/'+nonce){
  r.presented=true;done();
 }
 res.statusCode=204;res.end();
});
ready.listen(0,'127.0.0.1');await once(ready,'listening');
const port=ready.address().port;
const shell=path.join(test,path.basename(entry)),name=path.basename(entry,'.html');
const profile=unique(process.env.GP_RUNTIME_CACHE??dir,'gp-web-game');
const clean=x=>x.replaceAll(nonce,'<test>').replace(/http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\//g,'<loopback>/');
try{
 r.server=(await client.init()).serverInfo;
 const before=sha(entry);
 const assets=await preview('probe',{file:entry});
 ok('Original bundle reachable with required browser headers',assets.passed&&assets.files.length>=4);
 for(const f of assets.files){
  assert.equal(f,path.basename(f));
  fs.copyFileSync(path.join(path.dirname(entry),f),path.join(test,f),fs.constants.COPYFILE_EXCL);
 }
 const src=fs.readFileSync(shell,'utf8'),needle="setStatusMode('hidden');";
 assert(src.lastIndexOf(needle)>src.indexOf('startGame('));
 const setup="let gp_frames=0; function gp_after(){ if(++gp_frames<14) requestAnimationFrame(gp_after); else fetch('http://127.0.0.1:"+port+"/frames/"+nonce+"',{mode:'no-cors'}); } requestAnimationFrame(gp_after);";
 const pos=src.lastIndexOf(needle)+needle.length;
 const modified=src.slice(0,pos)+'\n'+setup+'\n'+src.slice(pos);
 fs.writeFileSync(shell,modified.replace('</body>','<img hidden crossorigin="anonymous" src="http://127.0.0.1:'+port+'/hold/'+nonce+'"></body>'));
 const main=await preview('start',{file:shell,ttl_seconds:300});
 const image=path.join(path.dirname(report),path.basename(report,'.json')+'.png');
 const run=await exec(browser,['--headless','--no-first-run','--disable-extensions','--disable-sync','--disable-background-networking',
  '--no-default-browser-check','--mute-audio','--user-data-dir='+profile,'--window-size=1280,720','--screenshot='+image,
  '--enable-logging=stderr','--timeout=125000',main.url],{cwd:profile,timeout:140000,limit:1024*1024});
 r.image=image;r.exit=run.exit;
 const log=clean(run.log);
 r.webgl=/WebGL 2/.test(log);
 r.webgl_info=(log.match(/^.*WebGL 2.*$/gm)??[]).slice(-2).map(t=>t.slice(0,320));
 r.errors=log.split('\n').filter(x=>/SCRIPT ERROR:|SHADER ERROR:|CONSOLE.*"ERROR:|Uncaught RuntimeError|WebAssembly\.instantiate\(\).*failed/i.test(x)).slice(0,32).map(line=>line.slice(0,560));
 r.tail=log.slice(-1000);
 ok('Shell initialized, WebGL2 active, 14 browser animation frames after start',!run.exit&&r.presented&&r.webgl);
 ok('Gameplay image saved',fs.existsSync(image)&&fs.statSync(image).size>5000);
 r.image_sha256=sha(image);
 ok('Godot reported no runtime errors',!r.errors.length);
 const assetsTest=['.pck','.wasm','.js'].map(s=>name+s);
 ok('Unchanged original HTML, WASM, JavaScript and PCK',before===sha(entry)&&assetsTest.every(t=>sha(path.join(test,t))===sha(path.join(path.dirname(entry),t))));
 const stop=await preview('stop');ok('Server released',stop.stopped&&!(await preview('status')).active);
 r.ok=true;
}catch(e){r.error=clean(e.stack);r.details=e.details;console.error(r.error);console.error(JSON.stringify(r.errors??r.details)?.slice(0,410));process.exitCode=1}
finally{
 await preview('stop').catch(()=>{});
 done();ready.close();ready.closeAllConnections();
 await client.close();r.finished=new Date().toISOString();receipt(report,r);
 if(path.dirname(profile)===fs.realpathSync(process.env.GP_RUNTIME_CACHE??dir)&&path.basename(profile).startsWith('gp-web-game-')&&fs.realpathSync(profile)===profile)
  fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
 console.log(r.ok,r.image);
}