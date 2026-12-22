import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {ProtocolSocket} from './protocol-socket.mjs';
import {fault,invalid,root,readJSON} from './config.mjs';
import {abortSignal,remaining} from './requests.mjs';

const config=readJSON(path.join(root,'managed.local.json'))??{};
const win=process.platform==='win32';
const tool=(k,fallback)=>process.env[k]||config[k]||fallback;
const dotnet=tool('GODOT_PIPELINE_DOTNET',win?'dotnet.exe':'dotnet');
const mono=tool('GODOT_MONO_BIN',win?'godot-mono.exe':'godot-mono');
const dbg=tool('NETCOREDBG',win?'netcoredbg.exe':'netcoredbg');
const lsp=tool('OMNISHARP_BIN',win?'OmniSharp.exe':'OmniSharp');

export const managedPaths={dotnet,mono,netcoredbg:dbg,omnisharp:lsp};
export function managedEnv() {
  const env={...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_NOLOGO:'1',
    DOTNET_CLI_UI_LANGUAGE:'en',MSBUILDDISABLENODEREUSE:'1'};
  if(path.isAbsolute(dotnet)) {
    const dir=path.dirname(dotnet);
    env.DOTNET_ROOT=dir;
    env.DOTNET_HOST_PATH=dotnet;
    env.DOTNET_MULTILEVEL_LOOKUP='0';
    const name=Object.keys(env).find(k=>k.toUpperCase()==='PATH')??'PATH';
    env[name]=dir+path.delimiter+env[name];
  }
  if(config.cache) {
    env.DOTNET_CLI_HOME=path.join(config.cache,'cli');
    env.NUGET_PACKAGES=process.env.NUGET_PACKAGES||path.join(config.cache,'nuget');
  }
  return env;
}
export function csproj(p) {
  const entries=fs.readdirSync(p.project_path).filter(x=>x.endsWith('.csproj'));
  if(p.csproj){
    const full=path.resolve(p.project_path,p.csproj);
    if(!fs.existsSync(full)||!full.endsWith('.csproj')||path.relative(p.project_path,full).startsWith('..')) invalid('Use a .csproj in this project');
    return full;
  }
  if(entries.length!==1)invalid('Expected one .csproj, or pass csproj explicitly');
  return path.join(p.project_path,entries[0]);
}
export async function build(p) {
  const project=csproj(p);
  const args=['build',project,'--configuration','Debug','--disable-build-servers','--nologo','--verbosity','minimal'];
  if(p.no_restore)args.push('--no-restore');
  try {
    const {stdout,stderr}=await promisify(execFile)(dotnet,args,{cwd:p.project_path,env:managedEnv(),
      timeout:remaining(p.timeout),maxBuffer:8*1024*1024,windowsHide:true,signal:abortSignal()});
    return {built:true,project,output:(stdout+'\n'+stderr).trim().slice(-8000)};
  }catch(err){
    throw fault(err.killed?'TIMEOUT':err.code==='ENOENT'?'DEPENDENCY_MISSING':'COMPILATION_ERROR',
      'Managed build failed: '+err.message.slice(0,512),{project,output:[err.stdout,err.stderr].join('\n').slice(-8000)});
  }
}

export function adapter(name,args,dir) {
  const exe=managedPaths[name];
  const child=spawn(exe,args,{env:managedEnv(),cwd:dir,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const wire=new ProtocolSocket(child,name);
  wire.stderr='';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',data=>{wire.stderr=(wire.stderr+data).slice(-4000);});
  return wire;
}
