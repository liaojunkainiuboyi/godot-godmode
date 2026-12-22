import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fault,invalid,readJSON,state,alive,endpoint} from '../config.mjs';
import {claim,hash,sha,exists,resource,projectPath,str,ensureIdle} from './util.mjs';
import {checkCancelled} from '../requests.mjs';

function directory(p){
 const base=projectPath(p,'.godot/godot_pipeline_transactions',true);
 return base;
}
function syncParent(dir){
 if(process.platform==='win32')return;
 const fd=fs.openSync(dir,'r');
 try{fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
}
function durable(file,b,mode=0o600){
 const parent=path.dirname(file);
 fs.mkdirSync(parent,{recursive:true});
 const tmp=path.join(parent,'.gp-'+randomUUID()+'.tmp');
 try{
  const fd=fs.openSync(tmp,'wx',mode);
  try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  fs.renameSync(tmp,file);syncParent(parent);
 }finally{fs.rmSync(tmp,{force:true})}
}
const digest=f=>exists(f)?sha(f):null;
const info=row=>({path:row.path,before:row.before,after:row.after});
function entries(p){
 const dir=directory(p); if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir).filter(id=>/^[0-9a-f-]{36}$/.test(id)).map(id=>{
  const file=projectPath(p,'.godot/godot_pipeline_transactions/'+id+'/record.json',true);
  if(!exists(file))return null; // pre-write backup phase only
  const r=readJSON(file);
  if(!r||r.id!==id||!Array.isArray(r.files))throw fault('CORRUPT_JOURNAL','Cannot read '+id);
  return r;
 }).filter(Boolean).sort((a,b)=>b.created-a.created);
}
export function history(p,limit=30){
 return entries(p).slice(0,limit).map(({id,status,created,label,files})=>({id,status,label,created,count:files.length}));
}
function record(p,r){
 durable(path.join(directory(p),r.id,'record.json'),JSON.stringify(r,null,2));
}
function restore(p,r,apply){
 const targets=r.files.map((x,i)=>{
  const f=projectPath(p,x.path),now=digest(f);
  const bak=projectPath(p,'.godot/godot_pipeline_transactions/'+r.id+'/'+i+'.original',true);
  if(x.before!==null&&digest(bak)!==x.before)throw fault('CORRUPT_JOURNAL','Backup checksum failed for '+x.path);
  return {f,now,x,bak};
 });
 const conflicts=targets.filter(t=>t.now!==t.x.before&&t.now!==t.x.after).map(t=>t.x.path);
 const result={id:r.id,status:r.status,conflicts,files:r.files.map(info),applied:false};
 if(!apply)return result;
 if(conflicts.length){
  if(r.status!=='committed'){r.status='quarantined';record(p,r)}
  throw fault('CONFLICT','Changes outside the transaction must be preserved',result);
 }
 r.status='restoring';record(p,r);
 for(const {f,x,bak} of targets.reverse()){
  const now=digest(f);
  if(now===x.before)continue;
  if(now!==x.after)throw fault('CONFLICT','Concurrent file modification '+x.path);
  if(x.before===null){fs.unlinkSync(f);syncParent(path.dirname(f))}
  else durable(f,fs.readFileSync(bak),x.mode);
  if(digest(f)!==x.before)throw fault('RESTORE_FAILED','Unable to restore '+x.path);
 }
 r.status='rolled_back';record(p,r);return {...result,status:r.status,applied:true};
}
function pending(r){return ['prepared','restoring','quarantined'].includes(r.status)}
export function recover(p,{id,apply=false},rollback=false){
 if(rollback&&!id)invalid('rollback requires id');
 if(apply)ensureIdle(p);
 const lock=apply?claim(directory(p),'journal'):null;
 try{
  let rows=entries(p).filter(r=>(!id||r.id===id)&&(rollback?r.status==='committed':pending(r)));
  if(id&&!rows.length)invalid('No matching transaction in this state');
  return {recovered:rows.map(r=>restore(p,r,apply)),applied:apply};
 }finally{lock?.()}
}
// Input is a set of whole-file postimages with the source digests observed during planning.
// Existing mutable files are never written on unchecked content.
export function commit(p,plan,{label='batch',apply=false,editorPid,allowGame=false,interruptAfter}={}){
 if(!plan.length)return {applied:false,files:[],unchanged:true};
 if(plan.length>4096)invalid('Transaction limit 4096 files');
 const seen=new Set();
 const targets=plan.map(x=>{
  const f=projectPath(p,x.path),key=process.platform==='win32'?f.toLowerCase():f;
  if(seen.has(key))invalid('Duplicate target '+x.path);seen.add(key);
  if(fs.existsSync(f)&&!exists(f))invalid('Not a file '+x.path);
  const before=digest(f),after=x.data==null?null:hash(x.data);
  if(x.expected!==undefined&&before!==x.expected)throw fault('CONFLICT','Source digest changed',{path:x.path,expected:x.expected,actual:before});
  if(apply&&before!==null&&x.expected===undefined)throw fault('EXPECTED_HASH','Supply expected SHA-256 to change an existing file',{path:x.path,actual:before});
  return {f,data:x.data,file:{path:resource(p,f),before,after,mode:before===null?0o644:fs.statSync(f).mode&0o777}};
 }).filter(t=>t.file.before!==t.file.after);
 const files=targets.map(t=>t.file);
 if(!apply||!files.length)return {files:files.map(info),applied:false,unchanged:!files.length};
 if(editorPid){
  if(endpoint(p,'editor')?.pid!==editorPid||fs.existsSync(state(p,'guard')))throw fault('BUSY','Editor changed or read-only');
 }else ensureIdle(p,allowGame);
 const base=directory(p),unlock=claim(base,'journal');
 const r={id:randomUUID(),created:Date.now(),label,status:'preparing',files};
 try{
  for(const old of entries(p).filter(pending))restore(p,old,true);
  const dir=path.join(base,r.id);fs.mkdirSync(dir);
  for(const [i,{f,file}] of targets.entries()){
   if(digest(f)!==file.before)throw fault('CONFLICT','Plan expired '+file.path);
   if(file.before!==null){
    const b=fs.readFileSync(f);
    if(hash(b)!==file.before)throw fault('CONFLICT','Backup changed '+file.path);
    durable(path.join(dir,i+'.original'),b);
   }
  }
  r.status='prepared';record(p,r);
  try{
   for(const [i,{f,data,file}] of targets.entries()){
    checkCancelled();
    if(digest(f)!==file.before)throw fault('CONFLICT','Concurrent write '+file.path);
    if(file.after===null){fs.unlinkSync(f);syncParent(path.dirname(f))}
    else durable(f,data,file.mode);
    if(digest(f)!==file.after)throw fault('WRITE_FAILED',file.path);
    if(typeof interruptAfter==='function')interruptAfter(i+1); // private test seam, never deserialized
   }
   r.status='committed';record(p,r);
   return {applied:true,id:r.id,status:r.status,files:files.map(info)};
  }catch(e){
   r.status='restoring';restore(p,r,true);throw e;
  }
 }finally{unlock()}
}
