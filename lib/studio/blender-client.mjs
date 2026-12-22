import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {root,readJSON,fault,invalid} from '../config.mjs';
import {remaining,checkCancelled,abortSignal} from '../requests.mjs';
import {nint} from './util.mjs';

// Invoke the configured, authenticated Blender MCP, never import bpy here.
// Locks and jobs belong to the same stdio session throughout the exchange.
export async function session(o,p,task,write=false){
 const port=nint(o.port??9876,1,65535);
 const cfg=readJSON(path.join(root,'studio.local.json'))?.blender||{};
 const py=process.env.GP_BLENDER_MCP_PYTHON||cfg.python||'';
 const bridge=process.env.GP_BLENDER_MCP_SCRIPT||cfg.script||'';
 if(!fs.existsSync(py)||!fs.existsSync(bridge))throw fault('BLENDER_UNAVAILABLE','Configure GP_BLENDER_MCP_PYTHON and GP_BLENDER_MCP_SCRIPT for guarded live GUI MCP');
 const child=spawn(py,['-I',bridge,'--host','127.0.0.1','--port',String(port)],{windowsHide:true,env:{...process.env,PYTHONUTF8:'1',BLENDER_MCP_DISABLE_TELEMETRY:'1'},stdio:['pipe','pipe','pipe']});
 const exit=once(child,'exit').catch(()=>{});
 child.stderr.resume(); child.stdin.on('error',()=>{});
 const pending=new Map();
 const end=Date.now()+(p.timeout??30000);
 let seq=0,lock=false,job=null,clean=false;
 createInterface({input:child.stdout}).on('line',line=>{
  let msg;try{msg=JSON.parse(line)}catch{return}
  const handler=pending.get(msg.id);
  if(handler)handler(msg);
 });
 child.on('close',()=>{for(const fn of pending.values())fn({error:{message:'Blender MCP session closed'}})});
 function send(method,params,id){child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n')}
 async function request(method,params){
  if(!clean)checkCancelled();
  const id=++seq;
  return new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{pending.delete(id);reject(fault('TIMEOUT','Blender MCP deadline. Inspect job and scene before retry.',{port,job}))},clean?3500:remaining(Math.max(1,end-Date.now())));
   pending.set(id,msg=>{pending.delete(id);clearTimeout(timer);
     if(msg.error)reject(fault('BLENDER_MCP',msg.error.message,{port,job}));else resolve(msg.result)});
   send(method,params,id);
  });
 }
 async function tool(name,args={}){
  const r=await request('tools/call',{name,arguments:args});
  const raw=r.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
  if(r.isError)throw fault('BLENDER_MCP',name+' '+raw.slice(-1300),{port,job});
  const data=r.structuredContent?.result??r.structuredContent??raw;
  if(typeof data==='string')try{return JSON.parse(data)}catch{}
  return data;
 }
 try{
  await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'godot-pipeline',version:'3.1.0'}});
  send('notifications/initialized',{});
  const status=await tool('workspace_status');
  if(!status.pid||status.port!==port)throw fault('BLENDER_UNAVAILABLE','Wrong port or no guarded GUI',status);
  if(o.blender_pid&&status.pid!==o.blender_pid)throw fault('INSTANCE_CHANGED','Blender PID changed');
  const addon=await tool('get_addon_status');
  const scene=await tool('get_scene_info',{limit:4,fields:['settings','details']});
  if(write){
   if(!status.may_write||status.modal||status.executing)throw fault('BUSY','Blender workspace in use');
   const lease=await tool('workspace_lock',{action:'acquire',seconds:300});
   lock=true;
   const current=await tool('workspace_status');
   if(!current.may_write||current.pid!==status.pid||current.generation!==status.generation||current.instance!==status.instance||!current.owner||current.session!==current.owner)throw fault('BUSY','No verified Blender write lease',lease);
  }
  const ctx={status,addon,scene,tool,port,mark:id=>{job=id},check:async()=>{
    checkCancelled();
    if(Date.now()>end)throw fault('TIMEOUT','Inspect the submitted job before retrying',{job,port});
    const now=await tool('workspace_status');
    if(now.pid!==status.pid||now.instance!==status.instance||now.generation!==status.generation||write&&(!now.may_write||now.owner!==now.session))throw fault('INSTANCE_CHANGED','Blender scene changed',{port,job});
    return now;
  }};
  return await task(ctx);
 }catch(e){
  if(job)e.details={...e.details,job_id:job,port,warning:'Inspect this job before any retry.'};
  throw e;
 }finally{
  clean=true;
  if(lock)await tool('workspace_lock',{action:'release'}).catch(()=>{});
  child.stdin.end();
  const timer=setTimeout(()=>child.kill(),3200);
  await exit;clearTimeout(timer);
 }
}
