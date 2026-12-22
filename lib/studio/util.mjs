import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {invalid,fault,atomic,endpoint,listRuntimeInstances,state,alive} from '../config.mjs';
import {abortSignal,checkCancelled,remaining} from '../requests.mjs';
export const hash=b=>createHash('sha256').update(b).digest('hex');
export const sha=f=>hash(fs.readFileSync(f));
export const exists=f=>fs.statSync(f,{throwIfNoEntry:false})?.isFile()===true;
// Keep input artifacts intact across case aliases, symlinked parents and hard links.
export function separateReport(destination,...files){
 if(!destination)return;
 const norm=f=>{
  let v=path.resolve(f),base=v;
  while(!fs.existsSync(base)&&path.dirname(base)!==base)base=path.dirname(base);
  if(fs.existsSync(base))v=path.join(fs.realpathSync.native(base),path.relative(base,v));
  return process.platform==='win32'?v.toLowerCase():v;
 };
 const d=norm(destination),stat=fs.statSync(destination,{throwIfNoEntry:false,bigint:true});
 for(const file of files){
  if(typeof file!=='string'||!file||file.includes('\0'))continue;
  const other=stat?.ino?fs.statSync(file,{throwIfNoEntry:false,bigint:true}):null;
  if(norm(file)===d||other&&stat.dev===other.dev&&stat.ino===other.ino)invalid('Use a separate report destination');
 }
}
export const slash=s=>s.replaceAll('\\','/');
export const resource=(p,f)=>'res://'+slash(path.relative(p.project_path,f));
export function str(s,label='value'){if(typeof s!=='string'||!s.trim()||s.includes('\0'))invalid('Expected nonempty '+label);return s}
export function name(s){
 if(!/^[\p{L}\p{N}_-][\p{L}\p{N}_ .-]{0,90}$/u.test(str(s))||/[. ]$/.test(s)||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s))invalid('Invalid name '+s);
 return s;
}
export function bounded(x,lo,hi,label='number'){
 if(!Number.isFinite(x)||x<lo||x>hi)invalid(label+' must be '+lo+'..'+hi);return x;
}
export const nint=(v,l,h)=>{if(!Number.isInteger(v))invalid('Expected integer');return bounded(v,l,h)};
export function vec(v,n=3){
 if(!Array.isArray(v)||v.length!==n||!v.every(x=>Number.isFinite(x)&&Math.abs(x)<1e8))invalid('Expected '+n+' finite components');
 return v;
}
export function under(root,f){
 const rel=path.relative(path.resolve(root),path.resolve(f));
 return rel!==''&&!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
export function projectPath(p,value,allowHidden=false){
 const rel=slash(str(value,'relative project path')).replace(/^res:\/\//,'');
 const items=rel.split('/');
 if(items.some(s=>!s||s==='.'||s==='..'||s.includes(':')||/[. ]$/.test(s)||/[<>"|?*\x00-\x1F]/.test(s)||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)||(!allowHidden&&s.startsWith('.'))))invalid('Unsafe or hidden project path');
 let full=path.resolve(p.project_path);
 for(const item of items){
  full=path.join(full,item);
  if(fs.lstatSync(full,{throwIfNoEntry:false})?.isSymbolicLink())invalid('Link in project path '+rel);
 }
 if(!under(p.project_path,full))invalid('Expected project path');
 return full;
}
export function ensureIdle(p,allowGame=false){
 if(fs.existsSync(state(p,'guard'))||endpoint(p,'editor')||(!allowGame&&listRuntimeInstances(p).length))throw fault('BUSY','Use an idle project or a private working copy');
}
export function outDir(dir){
 if(!path.isAbsolute(str(dir,'absolute directory')))invalid('Use an absolute output folder');
 fs.mkdirSync(dir,{recursive:true});return fs.realpathSync(dir);
}
export function unique(dir,prefix='run'){
 return fs.mkdtempSync(path.join(outDir(dir),name(prefix)+'-'));
}
export function receipt(file,data){atomic(file,JSON.stringify(data,null,2)+'\n');return file}
// Private engine settings, local secrets and signing material should not
// appear in search snippets or leave the project in a disposable stage.
export function privateFile(f){
 const file=path.basename(f).toLowerCase();
 return /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|export_credentials\.cfg|id_(?:rsa|ed25519))$/.test(file)||
   /(?:^|[_.-])(?:secrets?|credentials?|passwords?|private[_-]?key|tokens?)(?:[_.-].*)?\.(?:cfg|ini|json|toml|yaml|yml|env|txt)$/.test(file)||
   /\.(?:keystore|jks|pfx|p12|pem|key)$/.test(file);
}
export function list(dir,opts={}){
 const result=[];
 function scan(root){
  for(const ent of fs.readdirSync(root,{withFileTypes:true})){
   if(ent.isSymbolicLink()||opts.skip?.includes(ent.name)||(opts.project&&(ent.name.startsWith('.')||privateFile(ent.name))))continue;
   const file=path.join(root,ent.name);
   if(ent.isDirectory()){
    if(!opts.project||(!ent.name.startsWith('.')&&ent.name!=='node_modules'&&!fs.existsSync(path.join(file,'.gdignore'))))scan(file);
   }else if(ent.isFile())result.push(file);
  }
 }
 scan(dir);return result.sort();
}
export function cloneProject(p,dir,cache=false){
 if(under(p.project_path,dir)||path.resolve(dir)===path.resolve(p.project_path))invalid('Clone must be outside the project');
 if(fs.existsSync(dir))invalid('Clone must be new');
 fs.cpSync(p.project_path,dir,{recursive:true,filter:f=>!['.godot','.git','.svn','node_modules'].includes(path.basename(f).toLowerCase())&&!privateFile(f)&&!fs.lstatSync(f).isSymbolicLink()});
 if(cache){
  const source=path.join(p.project_path,'.godot'),dest=path.join(dir,'.godot');
  // Copy import data only. Never clone endpoint, guard or debugger state.
  if(fs.existsSync(source)&&!fs.lstatSync(source).isSymbolicLink()){
   const include=['imported','uid_cache.bin','global_script_class_cache.cfg','scene_groups_cache.cfg'];
   const ed=path.join(source,'editor');
   if(fs.existsSync(ed)&&!fs.lstatSync(ed).isSymbolicLink())include.push(...fs.readdirSync(ed).filter(n=>/^filesystem_cache\d+$/.test(n)).map(n=>'editor/'+n));
   for(const f of include)if(fs.existsSync(path.join(source,f)))fs.cpSync(path.join(source,f),path.join(dest,f),{recursive:true,filter:v=>!fs.lstatSync(v).isSymbolicLink()});
  }
 }
 return {...p,project_path:dir};
}
export async function exec(exe,args,{cwd,timeout=60000,env=process.env,input,limit=1024*1024,signal=abortSignal(),onData}={}){
 checkCancelled();
 const child=spawn(exe,args,{cwd,windowsHide:true,env,stdio:['pipe','pipe','pipe']});
 let log='',timed=false;
 for(const stream of [child.stdout,child.stderr]){
  stream.setEncoding('utf8');
  stream.on('data',d=>{log=(log+d).slice(-limit);onData?.(d)});
 }
 child.stdin.on('error',()=>{});child.stdin.end(input);
 const terminate=()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL')};
 signal?.addEventListener('abort',terminate,{once:true});
 const timer=setTimeout(()=>{timed=true;terminate()},remaining(timeout));
 try{
  const [exit,reason]=await once(child,'close');
  checkCancelled();
  if(timed)throw fault('TIMEOUT',path.basename(exe)+' exceeded deadline',log.slice(-1200));
  return {exit,reason,log:log.replace(/\x1b\[[\d;]*m/g,'').trim()};
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',terminate)}
}
export async function until(fn,timeout=15000){
 const end=Date.now()+remaining(timeout);
 while(Date.now()<end){checkCancelled();const value=await fn();if(value)return value;await delay(45)}
 throw fault('TIMEOUT','Timed out waiting for a verified state');
}
export function claim(dir,label){
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,name(label)+'.lock'),id=randomUUID();
 const record={id,pid:process.pid,at:Date.now()};
 const tmp=path.join(dir,id+'.pending');
 fs.writeFileSync(tmp,JSON.stringify(record),{flag:'wx'});
 try{
  for(let i=0;i<3;i++){
   try{fs.linkSync(tmp,file);return ()=>{try{if(JSON.parse(fs.readFileSync(file)).id===id)fs.unlinkSync(file)}catch{}}}
   catch(e){
    if(e.code!=='EEXIST')throw e;
    let owner;try{owner=JSON.parse(fs.readFileSync(file))}catch{continue}
    if(alive(owner.pid))throw fault('BUSY','Another process owns '+label);
    // A second stale-lock reaper cannot remove a replacement while we own this guard.
    let fd;const guard=file+'.reap';
    try{fd=fs.openSync(guard,'wx');
      if(JSON.parse(fs.readFileSync(file)).id===owner.id)fs.unlinkSync(file);
    }catch(e){if(!['ENOENT','EEXIST'].includes(e.code))throw e}
    finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(guard)}}
   }
  }
  throw fault('BUSY','Check lock '+label);
 }finally{fs.rmSync(tmp,{force:true})}
}
