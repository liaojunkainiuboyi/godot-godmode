// A dedicated, opt-in EditorPlugin endpoint. Plain editor imports must remain inert.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {fixture,removeFixture,report} from './testkit.mjs';
import {godot,install} from '../lib/config.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {sha,exec} from '../lib/studio/util.mjs';

const project=fixture('extends Node3D\n');
const exe=godot({},true);
const state={ok:false,started:new Date().toISOString(),checks:[],modes:{}};
const ck=(title,v)=>{assert(v,title);state.checks.push(title)};
const p={project_path:project},main=path.join(project,'main.tscn');
fs.writeFileSync(main,'[gd_scene format=3]\n[node name="Main" type="Node3D"]\n');
install(p);
const digest=sha(main),meta=path.join(project,'.godot');
fs.mkdirSync(meta,{recursive:true});
const reserved=path.join(meta,'godot_pipeline_editor.json');
fs.writeFileSync(reserved,'{"foreign":true}\n');
const marker=sha(reserved);
async function scenario(label,mode,flags,enabled=false){
 const auth=randomBytes(32).toString('hex');
 const env=importEnv(exe,{...process.env,GODOT_SILENCE_ROOT_WARNING:'1',GP_EMBEDDED_MCP:mode,GP_EMBEDDED_BEARER:auth,GP_EDITOR_ACTIVITY:'0'});
 const args=['--headless','--editor','--path',project,...flags];
 const child=spawn(exe,args,{cwd:project,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const exit=once(child,'exit');
 const file=path.join(meta,'godot_pipeline_editor_headless_'+child.pid+'.json');
 let log='',active=false,handle;
 const status=state.modes[label]={};
 for(const fd of [child.stdout,child.stderr])fd.on('data',s=>{log=(log+s).slice(-15000)});
 const end=Date.now()+42000;
 try{
  while(child.exitCode===null&&child.signalCode===null&&Date.now()<end){
   if(fs.existsSync(file)){
    active=true;
    try{handle=JSON.parse(fs.readFileSync(file,'utf8'))}catch{}
    if(handle?.port&&enabled)break;
   }
   await wait(20);
  }
  if(!enabled){ck(label+' stays offline',!active&&child.exitCode===0);return}
  ck(label+' endpoint',handle?.pid===child.pid&&handle.mcp_only&&handle.embedded_mcp&&!('token'in handle)&&!JSON.stringify(handle).includes(auth));
  status.engine=handle.godot_version;
  let seq=0;
  const headers={accept:'application/json, text/event-stream',authorization:'Bearer '+auth,'content-type':'application/json'};
  const send=(method,params={},route='/mcp',more={})=>fetch('http://127.0.0.1:'+handle.port+route,{
   method:'POST',headers:{...headers,...more},signal:AbortSignal.timeout(8000),
   body:JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})});
  const request=async(method,params={})=>{const res=await send(method,params);assert.equal(res.status,200);const rpc=await res.json();assert.equal(rpc.id,seq);return rpc};
  const call=(name,args={})=>request('tools/call',{name:'godot_'+name,arguments:args});
  const get=async(name,args={})=>{const r=await call(name,args);assert(!r.error&&r.result&&!r.result.isError,JSON.stringify(r).slice(0,380));return r.result.structuredContent};
  ck(label+' private RPC unavailable',(await send('editor.status',{},'/rpc')).status===404);
  ck(label+' distinct credential required',(await send('initialize',{},'/mcp',{authorization:'Bearer invalid'})).status===401);
  const hello=await request('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'headless-lab',version:'1'},capabilities:{}});
  headers['mcp-protocol-version']=hello.result.protocolVersion;
  const tools=(await request('tools/list')).result.tools;
  const names=status.tools=tools.map(t=>t.name);
  ck(label+' excludes unavailable UI and game',!names.includes('godot_view')&&!names.includes('godot_script_open')&&!names.some(n=>n.startsWith('godot_game_')));
  ck(label+' rejects hidden tool',(await call('view')).error?.code===-32602);
  let current;
  for(let i=0;i<70;i++){
   current=await get('state');
   if(current.ready&&current.scene==='res://main.tscn')break;
   await wait(35);
  }
  status.scene=current.scene;
  ck(label+' actual project context',current.headless&&current.ready&&current.scene==='res://main.tscn'&&current.project_info.title==='Pipeline Lab'&&current.project_info.main_path==='res://main.tscn');
  ck(label+' loaded tree',(await get('scene')).tree.name==='Main');
  const batch={steps:[{op:'create',name:'Check',type:'Marker3D',props:{position:[1,2,3]}}]};
  if(mode==='read'){
   ck('read excludes edits',names.length===5&&tools.every(x=>x.annotations.readOnlyHint)&&(await call('batch',batch)).error?.code===-32602);
  }else{
   if(label==='persist'){
    const initial=await get('scene_file');
    ck('clean disk digest and revision',initial.sha256===digest&&!!initial.revision&&initial.dirty!==true);
    const steps=[{op:'create',type:'Node3D',name:'Lot'}];
    for(let i=0;i<12;i++)steps.push({op:'create',type:'Marker3D',parent:'Lot',name:'Pin'+i,props:i===5?{visible:false}:{}});
    const changed=await get('batch',{steps,revision:initial.revision,apply:true});
    ck('thirteen local nodes',changed.applied&&changed.revision!==initial.revision);
    const conflict=await call('save_scene',{expected:'f'.repeat(64),apply:true,revision:changed.revision});
    ck('stale hash cannot save',conflict.result?.isError&&conflict.result.structuredContent?.errorCode==='CONFLICT'&&sha(main)===digest);
    // Exercise a real backing-file denial. Root on POSIX can bypass chmod.
    if(process.platform==='win32'||process.getuid?.()!==0){
     const mode=fs.statSync(main).mode&0o777;
     try{
      fs.chmodSync(main,0o444);
      const deny=await call('save_scene',{expected:initial.sha256,apply:true,revision:changed.revision});
      const row=deny.result?.structuredContent;
      ck('read only file rejected and backup retained',deny.result?.isError&&row?.errorCode==='ENGINE_ERROR'&&sha(main)===digest&&!!row.backup&&sha(row.backup)===digest);
      const disk=await get('scene_file');
      ck('failed save keeps editor revision',disk.revision===changed.revision&&disk.sha256===digest&&disk.dirty!==false);
     }finally{fs.chmodSync(main,mode)}
    }
    const written=await get('save_scene',{expected:initial.sha256,apply:true,revision:changed.revision});
    ck('headless save with verified backup',written.applied&&written.after===sha(main)&&written.after!==digest&&sha(written.backup)===digest);
    const post=await get('scene_file');
    ck('scene reports clean with new hash',post.sha256===written.after&&post.dirty!==true);
    status.after=written.after;
    return;
   }
   const prompts=(await request('prompts/list')).result.prompts;
   const doctor=await get('doctor');
   ck('studio matches live declarations',doctor.tools===names.length&&doctor.prompts===prompts.length&&prompts.length===4&&prompts.every(x=>x.name!=='verify_game')&&!current.play);
   ck('unavailable prompt omitted and refused',!!(await request('prompts/get',{name:'verify_game'})).error);
   ck('batch preview',!(await get('batch',batch)).applied);
   const applied=await get('batch',{...batch,apply:true,revision:current.revision});
   ck('edit in memory',applied.applied&&applied.revision!==current.revision&&(await get('node',{path:'Check'})).properties.position.args[1]===2);
   const undo=await get('history',{action:'undo',revision:applied.revision});
   ck('undo preserves source',undo.revision!==applied.revision&&!(await get('scene')).tree.children.length&&sha(main)===digest);
  }
 }finally{
  while(child.exitCode===null&&child.signalCode===null&&Date.now()<end)await wait(50);
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  const [code,signal]=await exit;
  status.code=code;
  const errors=log.split(/\r?\n/).filter(line=>/^(?:SCRIPT )?ERROR:/.test(line));
  Object.assign(status,{marker_preserved:sha(reserved)===marker,closed:!fs.existsSync(file),errors:errors.map(l=>l.replaceAll(auth,'[test key]'))});
  const clean=status.marker_preserved&&status.closed&&code===0&&errors.length===0;
  if(!clean)console.error(JSON.stringify({code,marker:status.marker_preserved,closed:status.closed,errors:status.errors}).slice(0,970));
  if(!clean||enabled&&!active){status.log=log.replaceAll(auth,'[test key]').slice(-2200);console.error(status.log)}
  ck(label+' clean exit without altering GUI discovery',clean&&!signal);
 }
}
try{
 await scenario('import','studio',['--import']);
 await scenario('plain','studio',['--quit-after','4']);
 await scenario('unconfigured','',['--quit-after','4','--','--gp-headless-mcp']);
 for(const mode of ['read','studio'])await scenario(mode,mode,['--quit-after','350','res://main.tscn','--','--gp-headless-mcp'],true);
 ck('original scene untouched',sha(main)===digest);
 await scenario('persist','studio',['--quit-after','450','res://main.tscn','--','--gp-headless-mcp'],true);
 const judge=path.join(project,'independent.gd');
 fs.writeFileSync(judge,[
  'extends SceneTree','func _initialize() -> void:',
  '    var packed := load("res://main.tscn") as PackedScene','    var root_node := packed.instantiate()',
  '    var lot := root_node.get_node("Lot")',
  '    var ok := root_node.get_child_count() == 1 and lot is Node3D and lot.get_child_count() == 12',
  '    for i in range(12):',
  '        var pin := lot.get_node("Pin" + str(i)) as Marker3D',
  '        ok = ok and is_instance_valid(pin) and pin.owner == root_node and pin.visible == (i != 5)',
  '    root_node.free()','    print("PERSISTENCE ", ok)','    quit(0 if ok else 1)',''
 ].join('\n'));
 const judgeResult=await exec(exe,['--headless','--path',project,'--script',judge],{cwd:project,env:importEnv(exe),timeout:30000});
 ck('fresh non-editor load and exact child flags',judgeResult.exit===0&&judgeResult.log.includes('PERSISTENCE true')&&!/ERROR:/.test(judgeResult.log));
 state.ok=true;
}catch(e){state.error={message:e.message,stack:e.stack};console.error(e.stack.slice(0,590));process.exitCode=1}
finally{state.finished=new Date().toISOString();report('headless_editor',state);console.log(state.ok,state.checks.length,state.modes.studio?.tools?.length);removeFixture(project)}
