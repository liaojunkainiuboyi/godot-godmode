import fs from 'node:fs';
import path from 'node:path';
import { install, invalid, listRuntimeInstances, local, projectFile, readJSON, state, endpoint, fault, validInstance } from './config.mjs';
import { rpc, waitReady, stop, stopAllRuntimes } from './bridge-client.mjs';
import { doctor, script, launch } from './cli-runner.mjs';
import { dap } from './dap-client.mjs';
import { playCommands, validatePlay, preparePlay, finishPlay, runScenario } from './playtest.mjs';
import { managed } from './managed.mjs';
import { managedPaths, managedEnv } from './managed-config.mjs';
import { lsp } from './lsp-client.mjs';

import {studioCommands,studio} from './studio.mjs';
// Single source for CLI validation, discovery and MCP option schemas. ! = required.
export const commands={
  ...playCommands,...studioCommands,
  install:'with_runtime_autoload',uninstall:'',doctor:'',status:'until_ready role instance',
  'script.check':'!file','script.import':'read_only',
  'editor.launch':'lsp_port dap_port debug_port wait read_only','editor.status':'','editor.set_auto_tick':'!enabled',
  'editor.reload_fs':'','editor.open_scene':'!path','editor.save_scene':'','editor.play':'scene',
  'editor.stop':'','editor.undo':'','editor.redo':'','editor.camera':'!action pos look_at rot',
  'editor.capture':'view output_path max_resolution','editor.logs':'limit',
  'editor.eval':'code file','editor.run_script':'!file entry args expected','editor.quit':'',
  'scene.tree':'max_depth include_transforms','node.get':'!path',
  'node.create':'!parent !type !name props','node.delete':'!path','node.reparent':'!path !new_parent',
  'node.set_prop':'!path !prop !value','signal.list':'!path',
  'signal.connect':'!source !signal !target !method','signal.disconnect':'!source !signal !target !method',
  'resource.list':'dir ext',
  'runtime.launch':'scene debug_collisions debug_navigation wait instance headless seed start_paused max_fps fixed_fps remote_debug_port user_args','runtime.status':'instance','runtime.instances':'',
  'runtime.stop':'instance all',
  'runtime.tree':'root max_depth include_transforms instance','runtime.get_prop':'!path !prop instance',
  'runtime.set_prop':'!path !prop !value instance','runtime.call':'!path !method args instance',
  'runtime.eval':'code file instance','runtime.reload_script':'!file keep_state instance',
  'runtime.input':'action key mode duration_ms mouse x y button direction sequence instance',
  'runtime.ui_tree':'only_visible instance','runtime.ui_click':'path name text instance','runtime.pause':'!enabled instance',
  'runtime.timescale':'!scale instance','runtime.step':'!frames kind instance',
  'runtime.capture':'output_path max_resolution camera pos look_at fov settle_frames instance',
  'runtime.watch_signal':'!path !signal !name instance','runtime.unwatch_signal':'!name instance','runtime.events':'name after limit instance',
  'runtime.contacts':'!path instance','runtime.raycast':'!from !to path areas collision_mask instance',
  'runtime.perf':'instance','runtime.logs':'limit instance','lsp.ping':'port','lsp.symbols':'!file port',
  'lsp.build':'no_restore csproj','lsp.shutdown':'','debug.launch':'file lines wait headless scene',
  'debug.attach':'!pid instance file lines wait','debug.disconnect':'','debug.pause':'thread_id','debug.output':'limit','debug.threads':'',
  'lsp.definition':'!file !line !character port','lsp.references':'!file !line !character port',
  'lsp.hover':'!file !line !character port','lsp.signature':'!file !line !character port',
  'lsp.completion':'!file !line !character limit port','lsp.rename':'!file !line !character !new_name apply port',
  'lsp.diagnostics':'!file port','debug.probe':'port','debug.breakpoints':'!file !lines port',
  'debug.continue':'port','debug.step':'!mode port','debug.stack':'port','debug.vars':'port','debug.eval':'!expr port'
};
for(const key of Object.keys(commands)){
  if(/^(?:debug|lsp)\./.test(key)||['runtime.launch','editor.launch'].includes(key))commands[key]=(commands[key]+' language').trim();
}
export const globalOptions=['project_path','godot','timeout','idempotency_key'];
const flags='help areas no_restore samples apply resume reseed injected_only headless start_paused with_runtime_autoload until_ready wait read_only all include_transforms debug_collisions debug_navigation only_visible'.split(' ');
const positive='timeout port lsp_port dap_port debug_port remote_debug_port frames max_resolution limit max_fps pid thread_id'.split(' ');
const integers=[...positive,'duration_ms','settle_frames','max_depth','seed','wait_ms','tolerance','line','character','after'];
const floats=['hitch_ms','max_diff_ratio','scale','x','y','fov'];
const vectors=['pos','look_at','rot'];
const json=['user_args','options','watch','ignore_rects','targets','tape','condition','steps','args','sequence','props','value'];
const choices={language:['gdscript','csharp'],kind:['process','physics'],role:['editor','runtime','all'],view:['2d','3d'],button:['left','right','middle'],direction:['up','down'],mouse:['click','wheel','move']};
const flag=k=>'--'+k.replaceAll('_','-');
export const fields=cmd=>commands[cmd].split(' ').filter(Boolean).map(f=>f.replace('!',''));
export function schema(k) {
  if(k==='from'||k==='to')return {type:'array',items:{type:'number'},minItems:2,maxItems:3,description:'World-space [x,y] or [x,y,z] ray endpoint'};
  if(k==='fixed_fps')return {type:'integer',minimum:1,maximum:1000,description:'Deterministic process delta via --fixed-fps. Disables real-time synchronization. Cannot combine with max_fps.'};
  if(k==='collision_mask')return {type:'integer',minimum:0,maximum:4294967295};
  if(k==='value') return {description:'JSON value. Godot compound types use {type,args}.'};
  if(k==='condition') return {type:'object',description:'{path, prop, component?, op:eq|ne|lt|lte|gt|gte|contains, value, tolerance?}, {path, op:exists|missing}, {metric, op, value}, or {all:[...]} / {any:[...]}.'};
  if(k==='user_args')return {type:'array',maxItems:32,items:{type:'string',minLength:1,maxLength:1024},description:'Non-secret game arguments after the -- separator, exposed via OS.get_cmdline_user_args(). Reserved --gp-* flags are blocked.'};
  if(k==='watch')return {type:'array',items:{type:'object'},description:'Profiler watches, up to 12 {path,prop} pairs.'};
  if(k==='targets')return {type:'array',items:{type:'object',properties:{path:{type:'string'},props:{type:'array',items:{type:'string'}}},required:['path','props']}};
  if(k==='idempotency_key')return {type:'string',description:'Optional per-bridge key for safe retries of the same RPC. Not for launch, stop, doctor or debug.'};
  if(k==='tape')return {type:'object',description:'v1 input tape from record_stop. Alternatively pass tape_path.'};
  if(k==='steps')return {type:'array',items:{type:'object'},description:'Ordered runtime test steps {op, ...arguments} scoped to a single instance.'};
  if(k==='ignore_rects')return {type:'array',items:{type:'array',items:{type:'integer'}}};
  if(k==='options')return {type:'object',description:'Operation fields. Search with godot_project op=catalog options={query:"task or route"}. Weak hits auto-retry. Empty query returns a bilingual directory.'};
  if(k==='props') return {type:'object'};
  if(k==='sequence'||k==='args') return {type:'array',items:k==='sequence'?{type:'object'}:{}};
  if(k==='lines') return {type:'array',items:{type:'integer',minimum:1}};
  if(vectors.includes(k)) return {type:'array',items:{type:'number'},minItems:3,maxItems:3};
  if(k==='read_only') return {type:'boolean',default:false};
  if(k==='keep_state') return {type:'boolean',default:true};
  if(flags.includes(k)||k==='enabled') return {type:'boolean'};
  if(integers.includes(k)) return {type:'integer',minimum:positive.includes(k)?1:0};
  if(floats.includes(k)) return {type:'number'};
  return {type:'string',...(choices[k]?{enum:choices[k]}:{})};
}
function help(query='',group='') {
  const list=Object.keys(commands).filter(k=>k.startsWith(group)).map(cmd=>{
    let usage=cmd.replace('.',' ');
    for(const word of commands[cmd].split(' ').filter(Boolean)) {
      const k=word.replace('!','');
      const arg=flag(k)+(flags.includes(k)?'':' <'+(choices[k]?.join('|') || (json.includes(k)?'json':vectors.includes(k)?'x,y,z':k))+'>');
      usage+=' '+(word.startsWith('!')?arg:'['+arg+']');
    }
    if(cmd==='runtime.eval'||cmd==='editor.eval') usage+=' (code may be positional)';
    return usage;
  }).filter(s=>s.includes(query.toLowerCase().replaceAll('.',' ')));
  return {version:'3.1.0',global:'--project-path <dir> --godot <exe> --timeout <ms> --idempotency-key <key> --help --query <term>',commands:list};
}
function convert(k,v) {
  if(json.includes(k)) {
    try {return JSON.parse(v);} catch {invalid(flag(k)+' expects JSON');}
  }
  if(k==='enabled'||k==='keep_state') {
    if(!['true','false'].includes(v)) invalid(flag(k)+' expects true|false');
    return v==='true';
  }
  if(k==='collision_mask')return v.trim()?Number(v):NaN;
  if(k==='lines' || k==='from'||k==='to'||vectors.includes(k)) {
    if(k==='lines' && (v==='none'||v==='[]')) return [];
    const parts=v.split(',');
    if(parts.some(s=>!s.trim())) invalid('Empty component in '+flag(k));
    return parts.map(Number);
  }
  if(integers.includes(k)||floats.includes(k)) return v.trim()?Number(v):NaN;
  return v;
}
function only(p,keys) {
  if(keys.filter(k=>Object.hasOwn(p,k)).length!==1) invalid('Specify exactly one of '+keys.map(flag).join(', '));
}
function input(p,nested=false) {
  const kinds=['action','key','mouse',nested?'wait_ms':'sequence'];
  only(p,kinds);
  const kind=kinds.find(k=>Object.hasOwn(p,k));
  if(nested) {
    const allowed=kind==='wait_ms'?['wait_ms']:kind==='mouse'?['mouse','x','y','button','direction']:[kind,'mode','duration_ms'];
    if(Object.keys(p).some(k=>!allowed.includes(k))) invalid('Invalid sequence item for '+kind);
  }
  if(kind==='sequence') {
    if(!Array.isArray(p.sequence)||!p.sequence.length||Object.keys(p).some(k=>fields('runtime.input').includes(k)&&k!=='sequence'&&k!=='instance')) invalid('Expected only a nonempty --sequence');
    for(const item of p.sequence) {
      if(!item || typeof item!=='object' || Array.isArray(item)) invalid('Expected input objects');
      input(item,true);
    }
    return;
  }
  if(kind==='wait_ms') {
    if(!Number.isSafeInteger(p.wait_ms)||p.wait_ms<0) invalid('Invalid wait_ms');
    return;
  }
  if(kind==='mouse') {
    if(!choices.mouse.includes(p.mouse)||!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.mode||'duration_ms' in p||
      (p.button!==undefined&&!choices.button.includes(p.button))||(p.direction!==undefined&&!choices.direction.includes(p.direction))) invalid('Mouse input requires move|click|wheel and x,y');
  } else if(typeof p[kind]!=='string'||!p[kind].trim()||!['press','release',kind==='key'?'tap':'hold'].includes(p.mode)||
    ['x','y','button','direction'].some(k=>k in p) || (p.duration_ms!==undefined&&(!Number.isSafeInteger(p.duration_ms)||p.duration_ms<0))) invalid('Invalid '+kind+' or --mode');
}
export function validate(cmd,p) {
  if(!Object.hasOwn(commands,cmd)) invalid('Unknown command '+cmd);
  const allowed=[...globalOptions,...fields(cmd)];
  for(const word of commands[cmd].split(' ')) if(word.startsWith('!')&&!Object.hasOwn(p,word.slice(1))) invalid('Missing '+flag(word.slice(1)));
  for(const [k,v] of Object.entries(p)) {
    if(!allowed.includes(k)) invalid('Unknown option '+flag(k)+' for '+cmd);
    const s=schema(k);
    const bad=()=>invalid('Invalid value for '+flag(k));
    if(s.type==='string' && (typeof v!=='string'||!v.trim()||s.enum&&!s.enum.includes(v))) bad();
    if(s.type==='boolean'&&typeof v!=='boolean') bad();
    if(s.type==='integer'&&(!Number.isSafeInteger(v)||v<s.minimum||v>(s.maximum??2147483647)||k.endsWith('port')&&v>65535)) bad();
    if(s.type==='number' && (!Number.isFinite(v)||k==='scale'&&v<0||k==='fov'&&(v<1||v>179))) bad();
    if(s.type==='array'&&!Array.isArray(v)) bad();
    if(k==='props'&&(v===null||typeof v!=='object'||Array.isArray(v))) bad();
    if(vectors.includes(k)&&(v.length!==3||!v.every(Number.isFinite))) bad();
    if(k==='lines'&&!v.every(x=>Number.isSafeInteger(x)&&x>=1)) bad();
  }
  if(cmd==='runtime.raycast'&&(![2,3].includes(p.from.length)||p.from.length!==p.to.length||
    !p.from.every(Number.isFinite)||!p.to.every(Number.isFinite)||p.from.every((n,i)=>n===p.to[i])))
    invalid('Use two distinct world positions of equal dimension (2D or 3D)');
  if(['debug.launch','debug.attach'].includes(cmd) && ((!!p.file!==!!p.lines) || (p.wait&&!p.lines?.length)))invalid('Use file and lines together. wait needs a breakpoint.');
  if(p.new_name && !/^[_\p{L}][_\p{L}\p{N}]*$/u.test(p.new_name))invalid('Expected a single identifier for new_name');
  validatePlay(cmd,p);
  if(p.idempotency_key && (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(p.idempotency_key) ||
    /^(install|uninstall|status|doctor|script\.|lsp\.|debug\.|runtime\.(launch|stop|instances)|editor\.(launch|quit))/.test(cmd))) invalid('idempotency_key is only for bridge operations, 1-128 alphanumeric ._:-');
  if(p.max_fps!==undefined&&p.fixed_fps!==undefined)invalid('Choose max_fps or fixed_fps, not both');
  if(p.user_args!==undefined) validateUserArgs(p.user_args);
  if(p.instance!==undefined&&!validInstance(p.instance)) invalid('Invalid --instance name (1-32 letters, digits, _, -; reserved: launch, default, *_launch)');
  if(cmd==='runtime.stop'&&p.all&&p.instance) invalid('Specify either --instance or --all, not both');
  if(cmd==='debug.step'&&!['into','over','out'].includes(p.mode)) invalid('Expected --mode over|into|out');
  if(cmd==='runtime.input') input(p);
  if(cmd==='runtime.ui_click') only(p,['path','name','text']);
  if(cmd==='editor.eval'||cmd==='runtime.eval') only(p,['code','file']);
  if(cmd==='editor.camera') {
    if(!['get','set'].includes(p.action)||p.rot&&p.look_at||((p.action==='set')!==!!(p.pos||p.rot||p.look_at))) invalid('Use camera get or set with pos, rot or look-at');
  }
  if(cmd==='runtime.capture' && (!!p.pos!==!!p.look_at||p.camera&&p.pos||p.fov!==undefined&&!p.pos)) invalid('Use camera OR pos + look-at [fov]');
  if(cmd==='editor.launch'&&new Set([p.lsp_port??6005,p.dap_port??6006,p.debug_port??null]).size!==3) invalid('Select distinct LSP, DAP and debug ports');
  if(cmd==='editor.open_scene'&&!p.path.startsWith('res://')||p.scene&&!p.scene.startsWith('res://')) invalid('Scene must be a res:// path');
  if(p.output_path&&!p.output_path.toLowerCase().endsWith('.png')) invalid('Expected a PNG path');
}
export async function execute(cmd,params={},menu) {
  validate(cmd,params);
  const p={timeout:30000,...params,project_path:path.resolve(params.project_path||'.')};
  if(cmd==='doctor') return doctor(p);
  if(['project.catalog','project.engines','project.discover','project.api','project.docs','project.api_diff','project.recipes'].includes(cmd))return studio(cmd,p,execute,menu);
  if(!fs.existsSync(projectFile(p))) invalid('No project.godot in '+p.project_path);
  if(Object.hasOwn(studioCommands,cmd))return studio(cmd,p,execute);
  if(p.file) {
    p.file=local(p,p.file);
    if(!fs.statSync(p.file,{throwIfNoEntry:false})?.isFile()) invalid('File not found: '+p.file);
    if(['editor.eval','runtime.eval'].includes(cmd)) {
      p.code=fs.readFileSync(p.file,'utf8').replace(/^\uFEFF/,'');
      delete p.file;
    }
  }
  if(cmd==='install'||cmd==='uninstall') return install(p,cmd==='uninstall');
  if(cmd==='status') {
    const roles=p.role&&p.role!=='all'?[p.role]:['editor','runtime'];
    const results=await Promise.all(roles.map(async r=>{
      if(!p.until_ready&&!endpoint(p,r)&&roles.length>1) return [r,{ready:false,offline:true}];
      return [r,p.until_ready?await waitReady(p,r):await rpc(p,r,r+'.status')];
    }));
    return Object.fromEntries(results);
  }
  const [group,op]=cmd.split('.');
  if(group==='script') return script(p,op==='check');
  if(group==='lsp'||group==='debug') {
    const managedOnly=['build','shutdown','attach','launch','pause','threads','disconnect','output'].includes(op);
    if(p.language==='csharp'||(!p.language&&(managedOnly||p.file?.toLowerCase().endsWith('.cs'))))return managed(group,op,p);
    if(managedOnly)invalid('Use language=csharp for this operation');
    const record=readJSON(state(p,'editor_launch'));
    if(record && record.pid===endpoint(p,'editor')?.pid) p.port??=group==='lsp'?record.lsp_port:record.dap_port;
    return group==='lsp'?lsp(op,p):dap(op,p);
  }
  const role=group==='runtime'?'runtime':'editor';
  if(cmd==='runtime.test')return runScenario(p,execute,validate);
  if(cmd==='runtime.instances') {
    const instances=listRuntimeInstances(p);
    return {count:instances.length,instances};
  }
  if(op==='launch') {
    if(p.language==='csharp')return launch({...p,godot:p.godot||managedPaths.mono,env:managedEnv()},role);
    return launch(p,role);
  }
  if(cmd==='runtime.stop'&&p.all) return stopAllRuntimes(p);
  if(cmd==='editor.quit'||cmd==='runtime.stop') return stop(p,role);
  if(op==='capture') p.output_path=path.resolve(p.output_path??(role==='runtime'&&p.instance?`runtime_${p.instance}_capture.png`:role+'_capture.png'));
  const body=Object.fromEntries(Object.entries(p).filter(([k])=>!globalOptions.includes(k)&&k!=='instance'&&k!=='all'));
  preparePlay(cmd,body);
  return finishPlay(cmd,p,await rpc(p,role,cmd,body));
}
export function validateUserArgs(args){
  if(!Array.isArray(args)||args.length>32||args.some(x=>typeof x!=='string'||!x.length||x.length>1024||/^(--$|--gp-|\+\+$)/i.test(x.trim())||/[\u0000\r\n]/.test(x))||args.join(' ').length>8192)invalid('Choose up to 32 non-empty game arguments (8192 characters maximum). No reserved --gp-*, -- or ++ arguments.');
}
export async function cli(argv) {
  const args=[], p=Object.create(null);
  for(let i=0;i<argv.length;i++) {
    const a=argv[i];
    if(!a.startsWith('--')) {args.push(a); continue;}
    const index=a.indexOf('=');
    const k=a.slice(2,index<0?undefined:index).replaceAll('-','_');
    if(Object.hasOwn(p,k)) invalid('Duplicate '+flag(k));
    if(flags.includes(k)) {
      if(index>=0) invalid('Unexpected value for '+flag(k));
      p[k]=true;
    } else {
      const v=index>=0?a.slice(index+1):argv[++i];
      if(v===undefined||v.startsWith('--')&&index<0) invalid('Missing value for '+flag(k));
      p[k]=convert(k,v);
    }
  }
  if(p.help||'query' in p||!argv.length) return help(p.query,args.join('.'));
  const cmd=Object.hasOwn(commands,args[0])?args.shift():args.splice(0,2).join('.');
  if(['editor.eval','runtime.eval'].includes(cmd)&&args.length===1&&!('code' in p)) p.code=args.shift();
  if(args.length) invalid('Unexpected positional argument');
  return execute(cmd,p);
}
export function errorResult(err) {
  return {ok:false,errorCode:err.errorCode||'ENGINE_ERROR',message:err.message||String(err),details:err.details};
}
