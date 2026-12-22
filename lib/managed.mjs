import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {pipeName,serve,sendLocal} from './local-session.mjs';
import {ManagedDap} from './managed-dap.mjs';
import {ManagedLsp} from './managed-lsp.mjs';
import {build,csproj,managedPaths} from './managed-config.mjs';
import {fault,invalid} from './config.mjs';
import {remaining,checkCancelled} from './requests.mjs';

const self=fileURLToPath(import.meta.url);
export async function managed(group,op,p){
  if(op==='build')return build(p);
  if(p.port)invalid('C# uses local stdio adapters; omit port');
  const project=p.project_path;
  if(!['disconnect','shutdown'].includes(op))csproj(p);
  if(p.file&&!p.file.toLowerCase().endsWith('.cs'))invalid('Use a .cs file for C# tools');
  const pipe=pipeName(project,'managed-v2-'+group);
  const until=Date.now()+remaining(p.timeout);
  const request=JSON.stringify({command:op,p,until})+'\n';
  const send=()=>sendLocal(pipe,request,until);
  const current=await send();
  if(current)return current;
  if(op==='shutdown'||op==='disconnect')return {active:false,closed:true};
  if(group==='debug'&&!['probe','launch','attach'].includes(op))throw fault('NO_SESSION','No C# debug session');
  const worker=spawn(process.execPath,[self,'--managed',group,project],{detached:true,stdio:'ignore',windowsHide:true});
  let error;
  worker.on('error',e=>{error=e;});
  worker.unref();
  do {
    checkCancelled();
    if(error)throw error;
    await delay(30);
    const result=await send();
    if(result)return result;
    if(worker.exitCode!=null)throw fault('ENGINE_ERROR','Managed session exited during startup',managedPaths);
  }while(Date.now()<until);
  throw fault('TIMEOUT','Managed session did not initialize');
}
if(import.meta.main && process.argv[2]==='--managed'){
  const [group,project]=process.argv.slice(3);
  const pipe=pipeName(project,'managed-v2-'+group);
  serve(pipe,()=>group==='debug'?new ManagedDap(project):new ManagedLsp(project));
}
