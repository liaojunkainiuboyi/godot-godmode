import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {Client,fixture,report,removeFixture,out} from './testkit.mjs';
import {install} from '../lib/config.mjs';
import {exec,sha,unique} from '../lib/studio/util.mjs';
const r={ok:false,checks:[],builds:[],browsers:[]},browser=process.env.GP_TEST_WEB_BROWSER;
const nonce=randomBytes(16).toString('hex');
let release;
const ready=http.createServer((req,res)=>{
 if(req.method==='GET'&&req.url==='/hold/'+nonce){
  const finish=()=>{if(!res.writableEnded){res.writeHead(204,{'Cross-Origin-Resource-Policy':'cross-origin','Access-Control-Allow-Origin':'*'});res.end()}};
  release=()=>setTimeout(finish,400);
  const timer=setTimeout(finish,16000);
  res.once('close',()=>clearTimeout(timer));if(r.web_frame)release();
  return;
 }
 if(req.method==='GET'&&req.url.startsWith('/'+nonce+'?platform=Web&frame=')){r.web_frame=req.url.split('=').at(-1);release?.()}
 res.writeHead(204,{'Cross-Origin-Resource-Policy':'cross-origin','Access-Control-Allow-Origin':'*'});res.end();
});
ready.listen(0,'127.0.0.1');await once(ready,'listening');
const game=[
 'extends Node','var observed:=0',
 'func _ready():','    RenderingServer.frame_post_draw.connect(rendered)',
 'func rendered():','    observed+=1','    if observed==5 and OS.has_feature("web"):',
 '        JavaScriptBridge.eval("document.title=\'GP-WEB-READY\'; fetch(\'http://127.0.0.1:'+ready.address().port+'/'+nonce+'?platform=Web&frame=5\',{mode:\'no-cors\'});")'
].join('\n');
const project=fixture(game,[
 '[node name="Card" type="ColorRect" parent="."]','offset_right = 1800.0','offset_bottom = 900.0','color = Color(0.04,0.08,0.18,1)',
 '[node name="Mark" type="ColorRect" parent="."]','offset_left = 62.0','offset_top = 54.0','offset_right = 74.0','offset_bottom = 138.0','color = Color(0.15,0.83,0.73,1)',
 '[node name="Title" type="Label" parent="."]','offset_left = 93.0','offset_top = 51.0','offset_right = 400.0','offset_bottom = 103.0','theme_override_font_sizes/font_size = 32','text = "Godot Pipeline"',
 '[node name="Status" type="Label" parent="."]','offset_left = 94.0','offset_top = 100.0','offset_right = 407.0','offset_bottom = 134.0','theme_override_font_sizes/font_size = 17','theme_override_colors/font_color = Color(0.45,0.88,0.80,1)','text = "WEBGL 2     /     LOCAL PREVIEW"'
].join('\n'));
const c=new Client(project),dir=process.env.GP_TEST_WEB_OUTPUT??out;
const build=(op,options={},code)=>c.call('build',{op,options,timeout:150000},code);
const preview=(action,params={},code)=>build('preview',{action,...params},code);
const check=(label,b)=>{assert(b,label);r.checks.push(label)};
try{
 install({project_path:project});const config=path.join(project,'project.godot'),initial=sha(config);
 r.server=(await c.init()).serverInfo;r.version=(await c.call('doctor')).version;
 const doctor=await build('doctor');r.engine=doctor.engine;
 check('Web export templates',doctor.templates.some(v=>v.files.some(f=>f.startsWith('web_nothreads_'))));
 for(const threads of [false,true]){
  const data=await build('export',{name:threads?'Threaded':'Demo',platforms:['web'],dir,threads,debug:threads});
  const entry=data.platforms[0];r.builds.push({mode:threads?'threaded':'single',folder:data.dir,file:entry.file,threads,web:entry.web,smoke:entry.smoke});
  check('bundle, template and checksums '+threads,data.passed&&data.bridge_removed&&data.verify.passed&&entry.smoke.passed&&entry.web.threads===threads);
  const probe=await preview('probe',{file:entry.file});
  check('MIME, browser isolation headers and HTTP content '+threads,probe.passed&&probe.files.includes(path.basename(entry.file))&&probe.bytes===entry.web.bytes&&probe.files.length>=4);
  const start=await preview('start',{file:entry.file,ttl_seconds:120});
  const url=new URL(start.url);assert(url.hostname==='127.0.0.1');
  await preview('start',{file:entry.file},'BUSY');
  const html=await fetch(url),body=await html.text();
  check('loopback HTML served '+threads,html.ok&&body.includes('GODOT_CONFIG')&&body.includes('startGame')&&html.headers.get('cross-origin-opener-policy')==='same-origin');
  if(browser){
   delete r.web_frame;release=null;
   // The headless screenshot CLI exits at load. Keep a harmless image
   // pending on an isolated copy until the game signals five completed draws.
   await preview('stop');
   const testFolder=unique(dir,'test-shell');
   fs.cpSync(path.dirname(entry.file),testFolder,{recursive:true});
   const testShell=path.join(testFolder,path.basename(entry.file));
   fs.writeFileSync(testShell,body.replace('</body>','<img hidden crossorigin="anonymous" src="http://127.0.0.1:'+ready.address().port+'/hold/'+nonce+'"></body>'));
   const testURL=(await preview('start',{file:testShell,ttl_seconds:120})).url;
   const profile=unique(process.env.GP_RUNTIME_CACHE??dir,'gp-web');
   const image=path.join(dir,threads?'web-preview-threaded.png':'web-preview.png');
   const read=await exec(browser,['--headless','--no-first-run','--disable-extensions','--disable-sync','--disable-background-networking',
    '--no-default-browser-check','--mute-audio','--user-data-dir='+profile,'--window-size=800,450','--screenshot='+image,
    '--enable-logging=stderr','--timeout=30000',testURL],{cwd:profile,timeout:50000,limit:10000});
   const tail=read.log.replaceAll(nonce,'<test>').replace(/http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\//g,'<loopback>/').slice(-2000);
   r.browsers.push({name:path.basename(browser),threads,exit:read.exit,web_frame:r.web_frame,image:fs.existsSync(image)?image:undefined,tail});
   check('real WebGL 2 draws in '+(threads?'threaded':'single-threaded')+' export',read.exit===0&&r.web_frame==='5'&&/WebGL 2/.test(read.log));
   if(path.dirname(profile)===fs.realpathSync(process.env.GP_RUNTIME_CACHE??dir)&&path.basename(profile).startsWith('gp-web-')&&fs.realpathSync(profile)===profile)
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});
  }
  const status=await preview('status');check('live server ownership '+threads,status.active&&status.requests>0);
  const stopped=await preview('stop');check('preview stops '+threads,stopped.stopped&&!(await preview('status')).active);
  await assert.rejects(fetch(url,{signal:AbortSignal.timeout(2000)}));
 }
 check('original lacks generated presets and config unchanged',!fs.existsSync(path.join(project,'export_presets.cfg'))&&initial===sha(config));
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await preview('stop').catch(()=>{});ready.close();ready.closeAllConnections();await c.close();report('web',r);if(r.ok)removeFixture(project);console.log(JSON.stringify(r))}
