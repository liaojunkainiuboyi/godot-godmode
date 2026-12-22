import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { addon, alive, atomic, endpoint, fault, godot, installed, listRuntimeInstances, local, projectFile, read, readJSON, roleKey, source, state, summary } from './config.mjs';
import { rpc, waitReady } from './bridge-client.mjs';
import { abortSignal, checkCancelled } from './requests.mjs';
import { launchLock } from './launch-lock.mjs';
import {importEnv} from './import-env.mjs';
import { protect } from './project-guard.mjs';

function exec(p,args,env=process.env) {
  return new Promise((resolve,reject)=>{
    execFile(godot(p),args,{env,signal:abortSignal(),windowsHide:true,timeout:p.timeout,maxBuffer:32*1024*1024,encoding:'utf8'},(err,out,stderr)=>{
      const log=(out+'\n'+stderr).replace(/\x1b\[[\d;]*m/g,'').trim();
      if(err?.killed) reject(fault('TIMEOUT','Godot timed out',log.slice(-2000)));
      else if(err && typeof err.code!=='number') reject(fault('ENGINE_ERROR',err.message));
      else resolve({exit:err?.code??0,log});
    });
  });
}
export async function doctor(p) {
  const {log}=await exec(p,['--version']);
  const version=log.split(/\r?\n/).find(line=>/^\d+\.\d+\./.test(line))||log;
  const info={pipeline:'3.1.0',node:process.version,godot:godot(p),gui:godot(p,true),version,compatible:/^4\.(?:4|5|6|7|8)(?:\.\d+)?\.stable/.test(version),
    ...(log!==version?{warnings:log.replace(version,'').trim()}:{}),
    project_path:p.project_path,project:fs.existsSync(projectFile(p)),...installed(p),
    editor:summary(p,'editor'),runtime:summary(p,'runtime'),runtime_instances:listRuntimeInstances(p)};
  if(!info.compatible) throw fault('ENGINE_ERROR','Expected Godot 4.4–4.8 stable',info);
  return info;
}
export async function script(p,check) {
  const args=['--headless','--path',p.project_path,...(check?['--check-only','-s',p.file]:['--import'])];
  const guard=!check && p.read_only===true ? protect(p) : null;
  let exit,log;
  try { ({exit,log}=await exec(p,args,check?undefined:importEnv(godot(p),guard?.env))); }
  finally { guard?.release(); }
  const diagnostics=Array.from(log.matchAll(/(?:SCRIPT )?ERROR:\s*(.+)(?:\r?\n\s*at:\s*(?:[^\r\n]*?\()?(.+?):(\d+)\)?)?/g),m=>({message:m[1],file:m[2]||p.file,line:Number(m[3])||null}));
  if(exit || diagnostics.length) throw fault(check?'COMPILATION_ERROR':'ENGINE_ERROR',diagnostics[0]?.message||'Godot failed',{exit,diagnostics,log:log.slice(-5000)});
  return {file:p.file,operation:check?'check':'import',exit,diagnostics,...(check?{}:{read_only:!!guard})};
}
export const launch=(p,role)=>launchLock(p,role,start);
async function start(p,role) {
  const editor=role==='editor';
  const key=roleKey(p,role);
  const current=endpoint(p,role);
  const previous=readJSON(state(p,key+'_launch'));
  const pending=!current&&previous?.starting&&Date.now()-previous.created_ms<300000&&alive(previous.pid);
  if(current||pending) {
    if(pending && editor && p.read_only && !previous.read_only)throw fault('ENGINE_ERROR','A writable editor is starting');
    const status=p.wait ? await waitReady(p,role) : pending ? {...previous} :
      {pid:current.pid,port:current.port,...(editor?{}:{instance:current.instance||''})};
    if(editor && !p.wait && !pending) status.read_only=(await rpc(p,role,'editor.status')).read_only;
    if(previous?.starting && previous.pid===status.pid && (current||p.wait)) {
      const e=endpoint(p,role);
      if(e?.pid===status.pid)atomic(state(p,key+'_launch'),JSON.stringify({...previous,starting:false,started_at:e.started_at}));
    }
    if(editor && p.read_only===true && !status.read_only) {
      throw fault('ENGINE_ERROR','The running editor is writable. Close it before launching with --read-only.');
    }
    return {...status,reused:true,...(p.user_args?.length?{user_args_applied:false}:{})};
  }
  if(editor && !(installed(p).installed && installed(p).enabled)) throw fault('ENGINE_ERROR','Run install before editor launch');
  const logfile=local(p,'.godot/godot_pipeline_'+key+'.log');
  fs.mkdirSync(path.dirname(logfile),{recursive:true});
  const args=['--path',p.project_path,'--log-file',logfile];
  const lsp_port=p.lsp_port??6005,dap_port=p.dap_port??6006;
  let launcher, expectedScene;
  if(editor) {
    args.push('--editor','--lsp-port',String(lsp_port),'--dap-port',String(dap_port));
    if(p.debug_port)args.push('--debug-server','tcp://127.0.0.1:'+p.debug_port);
    const main=read(projectFile(p)).match(/^run\/main_scene\s*=\s*"(res:\/\/.+?)"/m)?.[1];
    if(main && fs.existsSync(local(p,main))) {args.push(main); expectedScene=main;}
  } else {
    if(p.remote_debug_port)args.push('--remote-debug','tcp://127.0.0.1:'+p.remote_debug_port);
    if(p.headless) args.push('--headless');
    if(p.fixed_fps) args.push('--fixed-fps',String(p.fixed_fps));
    if(p.max_fps) args.push('--max-fps',String(p.max_fps));
    if(p.debug_collisions) args.push('--debug-collisions');
    if(p.debug_navigation) args.push('--debug-navigation');
    launcher='res://'+addon+'/runtime_launcher.tscn';
    if(fs.existsSync(local(p,launcher))) args.push(launcher);
    else {
      launcher=path.join(source,'runtime_bootstrap.gd');
      args.push('-s',launcher);
    }
    const userArgs=[];
    if(p.scene) userArgs.push('--gp-scene',p.scene);
    if(p.instance) userArgs.push('--gp-instance',p.instance);
    if(p.user_args)userArgs.push(...p.user_args);
    if(userArgs.length) args.push('--',...userArgs);
  }
  const guard=editor && p.read_only===true ? protect(p) : null;
  let spawnEnv=editor ? (guard?{...p.env,...guard.env}:p.env) : {...(p.env??process.env),GODOT_PIPELINE_INSTANCE:p.instance??'',
    GODOT_PIPELINE_PAUSE:p.start_paused?'1':'',GODOT_PIPELINE_SEED:String(p.seed??'')};
  spawnEnv={...(spawnEnv??process.env),GODOT_PIPELINE_LOG:logfile};
  let child;
  try {
    checkCancelled();
    child=spawn(godot(p,true),args,{env:spawnEnv,cwd:p.project_path,windowsHide:true,detached:true,stdio:'ignore'});
    await once(child,'spawn');
    guard?.watch(child.pid);
  } catch (err) {guard?.release(); throw err;}
  child.unref();
  const info={role,pid:child.pid,logfile,...(editor?{lsp_port,dap_port,debug_port:p.debug_port,read_only:!!guard}:{launcher,instance:p.instance||'',...(p.fixed_fps?{fixed_fps:p.fixed_fps}:{}),...(p.user_args?.length?{user_args_applied:true}:{})})};
  atomic(state(p,key+'_launch'),JSON.stringify({...info,starting:true,created_ms:Date.now()}));
  if(!p.wait) return info;
  try {
    const ready=await waitReady(p,role,child,expectedScene);
    if(ready.pid!==child.pid)throw fault('CONFLICT','Another process claimed this bridge during launch');
    atomic(state(p,key+'_launch'),JSON.stringify({...info,pid:ready.pid,started_at:endpoint(p,role)?.started_at}));
    return {...info,...ready};
  } catch(err) {
    if(alive(child.pid)) {
      child.kill();
      for(let i=0;i<20&&alive(child.pid);i++) await delay(100);
    }
    if(!alive(child.pid)) {
      const file=state(p,key);
      if(readJSON(file)?.pid===child.pid)fs.rmSync(file,{force:true});
      if(readJSON(state(p,key+'_launch'))?.pid===child.pid)fs.rmSync(state(p,key+'_launch'),{force:true});
    }
    err.details={...info,cause:err.details,log:fs.existsSync(logfile)?read(logfile).slice(-4000):''};
    throw err;
  }
}
