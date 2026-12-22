import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {fault,invalid} from '../config.mjs';
import {abortSignal,checkCancelled} from '../requests.mjs';
import {nint,name,str,sha} from './util.mjs';

const previews=new Map();
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.webp':'image/webp',
 '.svg':'image/svg+xml','.pck':'application/octet-stream','.wasm':'application/wasm','.ico':'image/x-icon'};
const suffixes=['.html','.js','.wasm','.pck','.png','.icon.png','.icon.svg','.apple-touch-icon.png','.icon.ico',
 '.audio.worklet.js','.audio.position.worklet.js','.worker.js','.side.wasm','.audio.position.worklet.wasm','.audio.worklet.wasm'];
const fail=msg=>{throw fault('INVALID_WEB_EXPORT',msg)};
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
function prefix(file,bytes){
 const fd=fs.openSync(file,'r'),b=Buffer.alloc(bytes);
 try{const n=fs.readSync(fd,b);return b.subarray(0,n)}finally{fs.closeSync(fd)}
}
export function bundle(file){
 if(!path.isAbsolute(str(file,'Web export .html'))||!file.endsWith('.html')||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())invalid('Use an exported .html file');
 const label=name(path.basename(file,'.html')),dir=fs.realpathSync(path.dirname(file)),files=new Map();
 if(!fs.statSync(dir).isDirectory())fail('Missing Web directory');
 let bytes=0;
 for(const suffix of suffixes){
  checkCancelled();
  const leaf=label+suffix,local=path.join(dir,leaf);
  const s=fs.lstatSync(local,{throwIfNoEntry:false});
  if(!s)continue;
  if(!s.isFile()||s.size===0||s.size>512*1024**2||fs.realpathSync(local)!==local)fail('Unsupported export file: '+leaf);
  bytes+=s.size;
  files.set(leaf,{leaf,local,bytes:s.size,sha256:sha(local),mime:mime[path.extname(leaf)],stamp:stamp(s)});
 }
 for(const ext of ['.html','.pck','.wasm','.js'])if(!files.has(label+ext))fail('Missing '+label+ext);
 const html=fs.readFileSync(files.get(label+'.html').local,'utf8');
 const wasm=prefix(files.get(label+'.wasm').local,8);
 const pck=prefix(files.get(label+'.pck').local,4).toString();
 if(wasm.toString('hex')!=='0061736d01000000'||pck!=='GDPC'||!html.includes('GODOT_CONFIG')||!html.includes('startGame('))fail('Expected a standard Godot Web HTML shell, PCK and WebAssembly module');
 const threads=/"threads"\s*:\s*true|\bGODOT_THREADS_ENABLED\s*=\s*true/.test(html);
 return {file:files.get(label+'.html').local,dir,label,files,bytes,threads};
}
async function open(assets){
 const nonce=randomBytes(24).toString('hex'),prefix='/'+nonce+'/';
 let host,closed=false,hits=0;
 const server=http.createServer((req,res)=>{
  const deny=code=>{res.writeHead(code,{'Content-Length':'0'});res.end()};
  if(req.headers.host!==host||!req.url.startsWith(prefix)||!['GET','HEAD'].includes(req.method))return deny(404);
  let leaf;
  try{leaf=decodeURIComponent(req.url.slice(prefix.length).split('?')[0])}catch{return deny(400)}
  const item=assets.files.get(leaf);
  if(!item)return deny(404);
  let fd;
  try{
   if(fs.realpathSync(item.local)!==item.local||stamp(fs.lstatSync(item.local))!==item.stamp)return deny(409);
   fd=fs.openSync(item.local,'r');
   if(stamp(fs.fstatSync(fd))!==item.stamp){fs.closeSync(fd);return deny(409)}
  }catch{if(fd!==undefined)fs.closeSync(fd);return deny(409)}
  hits++;
  res.writeHead(200,{'Content-Type':item.mime,'Cache-Control':'no-store','Content-Length':item.bytes,
   'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin',
   'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
  if(req.method==='HEAD'){fs.closeSync(fd);return res.end()}
  const stream=fs.createReadStream(item.local,{fd,autoClose:true});
  stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
 });
 server.on('connection',s=>s.unref());
 server.requestTimeout=20000;
 server.listen(0,'127.0.0.1');await once(server,'listening');
 host='127.0.0.1:'+server.address().port;
 const url='http://'+host+prefix+encodeURIComponent(assets.label+'.html');
 const close=()=>{if(!closed){closed=true;server.close();server.closeAllConnections()}};
 return {url,server,close,hits:()=>hits};
}
export async function probe(assets){
 const live=await open(assets);
 const digests=[];
 try{
  for(const file of assets.files.values()){
   checkCancelled();
   const url=new URL(encodeURIComponent(file.leaf),live.url);
   const response=await fetch(url,{signal:abortSignal(),redirect:'error'});
   const h=response.headers;
   if(response.status!==200||h.get('content-type')!==file.mime||h.get('cross-origin-opener-policy')!=='same-origin'||
     h.get('cross-origin-embedder-policy')!=='require-corp'||Number(h.get('content-length'))!==file.bytes)fail('Headers differ: '+file.leaf);
   const hash=createHash('sha256');
   for await(const chunk of response.body)hash.update(chunk);
   if(hash.digest('hex')!==file.sha256)fail('Served bytes differ: '+file.leaf);
   digests.push(file.leaf);
  }
  return {passed:true,kind:'http-integrity',files:digests,bytes:assets.bytes,scope:'Validated HTTP resources. Gameplay requires a WebGL 2 browser.'};
 }finally{live.close()}
}
export async function preview({o,p}){
 const key=fs.realpathSync.native(p.project_path),action=o.action??'probe',current=previews.get(key);
 if(!['probe','start','status','stop'].includes(action))invalid('Choose probe, start, status, stop');
 const keys=action==='start'?['action','file','ttl_seconds']:action==='probe'?['action','file']:['action'];
 if(Object.keys(o).some(k=>!keys.includes(k)))invalid('Expected '+keys.join(', '));
 if(action==='status')return current?current.status():{active:false};
 if(action==='stop'){current?.stop();return {active:false,stopped:!!current}}
 if(action==='start'&&current)throw fault('BUSY','Stop the previous Web preview on this project first');
 const assets=bundle(o.file);
 if(action==='probe')return probe(assets);
 if(previews.size>=4)throw fault('BUSY','Stop an existing preview first');
 const lifetime=nint(o.ttl_seconds??600,10,3600)*1000;
 const live=await open(assets),expires=new Date(Date.now()+lifetime).toISOString();
 const stop=()=>{clearTimeout(timer);live.close();previews.delete(key)};
 const timer=setTimeout(stop,lifetime);
 const status=()=>({active:true,file:assets.file,url:live.url,expires,resources:assets.files.size,requests:live.hits(),threads:assets.threads});
 if(path.basename(process.argv[1]||'')!=='godot-pipeline.mjs'){live.server.unref();timer.unref()}
 try{
  checkCancelled();
  previews.set(key,{status,stop});
  return status();
 }catch(e){stop();throw e}
}
