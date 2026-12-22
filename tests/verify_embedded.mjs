// This HTTP client talks straight to EditorPlugin. No MCP worker participates.
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fixture,removeFixture,report,until,out} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {install,endpoint,alive} from '../lib/config.mjs';
import {sha} from '../lib/studio/util.mjs';
fs.mkdirSync(out,{recursive:true});
const checks=[];
const ok=(label,v)=>{assert(v,label);checks.push(label)};
let project,pid,child;
try{
 for(const mode of ['','read','edit','play']){
  project=fixture('extends Node\n');
  const origin=path.join(project,'main.tscn');
  fs.writeFileSync(origin,mode==='play'?'[gd_scene format=3]\n[ext_resource type="Script" path="res://main.gd" id="1"]\n[node name="Main" type="Node3D"]\nscript = ExtResource("1")\n':'[gd_scene format=3]\n[node name="Main" type="Node3D"]\n');
  if(mode==='play')fs.writeFileSync(path.join(project,'main.gd'),[
   'extends Node3D','var ticks := 0','var clicks := 0','var actions := 0','var keys := 0','var motion := 0',
   'var private_channel_clean := not OS.has_environment("GP_INTERNAL_PREVIEW_KEY") and not OS.has_environment("GP_EMBEDDED_BEARER")',
   'func _ready():','\tvar bg := ColorRect.new()','\tbg.color = Color("123346")','\tbg.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)','\tadd_child(bg)',
   '\tvar check := Button.new()','\tcheck.name = "CheckIn"','\tcheck.text = "Ward 2W   /   Check in"','\tcheck.position = Vector2(48,50)','\tcheck.size = Vector2(235,48)',
   '\tcheck.pressed.connect(func(): clicks += 1)','\tadd_child(check)','\tprint("Preview game is ready")',
   'func _physics_process(_delta):','\tticks += 1','func _input(event):',
   '\tif event is InputEventAction and event.pressed and event.action == &"ui_right": actions += 1',
   '\tif event is InputEventKey and event.pressed and event.keycode == KEY_F: keys += 1',
   '\tif event is InputEventMouseMotion: motion += 1',''
  ].join('\n'));
  const hash=sha(origin);
  const p={project_path:project,timeout:85000};
  install(p);
  const key=randomBytes(32).toString('hex');
  process.env.GP_EMBEDDED_MCP=mode;
  process.env.GP_EMBEDDED_BEARER=key;
  let game;
  try{
   game=await execute('editor.launch',{...p,wait:true,lsp_port:17512,dap_port:17533});
  }finally{
   delete process.env.GP_EMBEDDED_MCP;
   delete process.env.GP_EMBEDDED_BEARER;
  }
  assert(!game.reused);
  pid=game.pid;
  try{
   const status=endpoint(p,'editor');
   const label=mode||'default';
   if(game.scene!=='res://main.tscn')await execute('editor.open_scene',{...p,path:'res://main.tscn'});
   const headers={'authorization':'Bearer '+key,'content-type':'application/json',accept:'application/json, text/event-stream'};
   let id=0;
   const post=(method,params={},h={},target='/mcp',notification=false)=>fetch('http://127.0.0.1:'+status.port+target,{method:'POST',headers:{...headers,...h},
    body:JSON.stringify({jsonrpc:'2.0',method,...(notification?{}:{id:++id}),params}),signal:AbortSignal.timeout(10000)});
   ok('separate token '+label,(await post('editor.status',{}, {},'/rpc')).status===401);
   if(!mode){
    ok('disabled by default',(await post('initialize')).status===404);
   }else{
    ok('invalid origin '+mode,(await post('initialize',{},{origin:'https://invalid.example'})).status===403);
    ok('invalid bearer '+mode,(await post('initialize',{},{authorization:'Bearer '+status.token})).status===401);
    const req=async(method,params={})=>{
     const r=await post(method,params);
     assert.equal(r.status,200);
     const data=await r.json();assert.equal(data.id,id);return data;
    };
    const init=(await req('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'test',version:'3'},capabilities:{}})).result;
    ok('handshake '+mode,init.serverInfo.name==='godot-pipeline-editor'&&init.protocolVersion==='2025-11-25');
    headers['mcp-protocol-version']=init.protocolVersion;
    ok('initialized '+mode,(await post('notifications/initialized',{}, {},'/mcp',true)).status===202);
    const tools=(await req('tools/list')).result.tools;
    ok('tool filter '+mode,tools.length===(mode==='read'?6:mode==='play'?19:8)&&!tools.some(t=>t.name.includes('eval')));
    const call=(name,args={})=>req('tools/call',{name:'godot_'+name,arguments:args});
    const get=async(name,args={})=>{
     const reply=await call(name,args);
     if(!reply.result||reply.result.isError)throw Error('direct '+name+' '+JSON.stringify(reply).slice(0,350));
     const result=reply.result.structuredContent;
     assert.deepEqual(result,JSON.parse(reply.result.content[0].text));
     return result;
    };
    const state=await get('state');
    ok('revision '+mode,state.revision&&state.scene==='res://main.tscn'&&state.writes===(mode==='edit'));
    ok('tree '+mode,(await get('scene')).tree.name==='Main');
    ok('node '+mode,(await get('node')).class==='Node3D');
    ok('resources '+mode,(await get('resources',{ext:'tscn'})).files.includes('res://main.tscn'));
    ok('API '+mode,(await get('api',{class:'Node3D',query:'translate',limit:64})).items.some(x=>x.name==='translate'));
    const shot=(await call('view',{view:'3d',max_resolution:520})).result;
    ok('inline viewport '+mode,shot.structuredContent.width>1&&Buffer.from(shot.content[1].data,'base64').subarray(1,4).toString()==='PNG');
    ok('no arbitrary channels '+mode,(await call('eval')).error.code===-32602&&(await call('node',{file:'other.txt'})).error.code===-32602);
    const batch={steps:[{op:'create',name:'Marker',type:'Marker3D',props:{position:[1,2,3]}}]};
    if(mode!=='play'){
     ok('no game authority '+mode,(await call('game_start',{confirm:true})).error.code===-32602);
    }else{
     const error=async(name,params,expected)=>{
      const reply=await call('game_'+name,params);
      assert(reply.result?.isError&&reply.result.structuredContent.errorCode===expected,JSON.stringify(reply).slice(0,300));
     };
     const status=()=>get('game_status');
     const ready=async()=>until(async()=>{
      const s=await status();
      if(s.state==='stopped')throw Error('preview exited during startup');
      return s.ready&&s.frame>1&&s;
     },30000);
     ok('play separate from edit',state.play&&!state.writes&&(await status()).state==='stopped');
     await error('start',{confirm:false},'INVALID_ARGUMENT');
     const launch=await get('game_start',{confirm:true});
     const {instance}=launch;
     child=launch.pid;
     const game=(op,args={})=>get('game_'+op,{instance,...args});
     const first=await ready();
     ok('preview handshake and separate game process',first.pid===child&&child!==pid&&alive(child)&&
       instance===first.instance&&first.scene==='res://main.tscn'&&first.port===0);
     await error('start',{confirm:true},'BUSY');
     await error('stop',{instance:'wrong'},'CONFLICT');
     ok('owner check and explicit opt-in',alive(child)&&
       (await call('game_input',{instance,key:'F',file:'bad'})).error.code===-32602);
     const nodes=await game('tree',{query:'CheckIn',limit:10});
     const button=nodes.nodes[0]?.path;
     const view=(await call('game_view',{instance,max_resolution:720})).result;
     const bytes=Buffer.from(view.content[1].data,'base64');
     ok('live game image from a separate viewport',view.structuredContent.width===720&&
       bytes.readUInt32BE(16)===720&&bytes.readUInt32BE(20)>100&&bytes.subarray(1,4).toString()==='PNG');
     fs.writeFileSync(path.join(out,'embedded-game.png'),bytes);
     const prop=async name=>(await game('get',{path:'.',prop:name})).value;
     ok('bounded search, visible UI and hidden credential',button==='/root/Main/CheckIn'&&
       (await game('ui')).controls.some(t=>t.path===button)&&await prop('private_channel_clean')===true);
     await error('get',{instance,path:'/root/PreviewRuntime',prop:'server'},'INVALID_ARGUMENT');
     await error('get',{instance,path:'../PreviewRuntime',prop:'name'},'INVALID_ARGUMENT');
     await error('get',{instance,path:'.',prop:'script'},'INVALID_ARGUMENT');
     ok('game properties restricted to the active scene',true);
     const clicked=await game('click',{path:button});
     await until(async()=>await prop('clicks')===1,2000);
     ok('button changes real game state',clicked.clicked===button);
     await game('input',{action:'ui_right',mode:'hold',duration_ms:85});
     await game('input',{key:'F',mode:'tap',duration_ms:80});
     await game('input',{mouse:'move',x:210,y:108});
     await error('input',{instance,action:'ui_left',key:'G',mode:'hold'},'INVALID_ARGUMENT');
     ok('action, key and mouse paths',await prop('actions')===1&&await prop('keys')===1&&await prop('motion')>0);
     const paused=await game('pause',{enabled:true});
     const count=await prop('ticks');
     const step=await game('step',{frames:7});
     await error('step',{instance,frames:121},'INVALID_ARGUMENT');
     ok('exact seven physics callbacks',paused.paused&&step.paused&&step.physics_ticks===7&&await prop('ticks')===count+7);
     ok('resume and performance data',!(await game('pause',{enabled:false})).paused&&Number.isFinite((await game('perf')).draw_calls));
     const logs=(await call('game_logs',{instance,limit:100})).result.structuredContent;
     ok('log source or explicit compatibility limitation',
       logs.source==='logger'&&JSON.stringify(logs.logs).includes('Preview game is ready')||logs.errorCode==='UNAVAILABLE');
     ok('graceful stop acknowledged',(await game('stop')).state==='stopping');
     await until(async()=>!alive(child)&&(await status()).state==='stopped',10000);
     const second=await get('game_start',{confirm:true});
     child=second.pid;
     const r=await ready();
     await error('stop',{instance},'CONFLICT');
     ok('stale stop cannot close a subsequent game',second.instance!==instance&&r.instance===second.instance&&alive(child));
     // Exit the editor while the second child is active. No game_stop here.
    }

    if(mode!=='edit')ok('direct readonly or play '+mode,(await call('batch',batch)).error.code===-32602);
    else{
     ok('preview',!(await get('batch',batch)).applied);
     const args={...batch,apply:true,revision:state.revision};
     const applied=await get('batch',args);
     ok('undo group',applied.revision!==state.revision&&(await get('node',{path:'Marker'})).properties.position.args[1]===2);
     ok('reject stale revision',(await call('batch',args)).result.structuredContent.errorCode==='CONFLICT');
     const undone=await get('history',{action:'undo',revision:applied.revision});
     ok('undo',undone.revision!==applied.revision&&!(await get('scene')).tree.children.length);
    }
   }
   const activity=(await execute('workshop.state',{...p,options:{activity_limit:128}})).activity;
   const recent=activity.records.filter(x=>x.channel==='MCP');
   ok('separate redacted direct activity '+label,!JSON.stringify(activity).includes(key)&&!JSON.stringify(activity).includes(status.token)&&
    (mode?recent.some(x=>x.op==='godot_view')&&recent.some(x=>!x.ok):!recent.length));
   ok('no scene writes '+label,sha(origin)===hash);
  }finally{
   const stopped=await execute('editor.quit',p);
   assert(stopped.stopped&&!stopped.forced&&!alive(pid));pid=null;
   if(child){
    await until(()=>!alive(child),10000);
    ok('closing editor releases its live game',!alive(child));child=null;
   }
   removeFixture(project);
  }
 }
 report('embedded',{ok:true,checks});console.log('Embedded editor MCP',checks.length);
}catch(e){report('embedded',{ok:false,checks,project,pid,error:e.stack});console.error(e,checks.at(-1));process.exitCode=1}
