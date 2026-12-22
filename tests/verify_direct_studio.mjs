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
const mode='studio',called=new Set(),result={ok:false,checks};
try{
  project=fixture('extends Node\n');
  const write=(name,body)=>fs.writeFileSync(path.join(project,name),body.trim()+'\n');
  const origin=path.join(project,'main.tscn');
  write('main.tscn',`
[gd_scene format=3]
[ext_resource type="Script" path="res://main.gd" id="1"]
[sub_resource type="BoxMesh" id="Box"]
[sub_resource type="BoxShape3D" id="Shape"]
[node name="Main" type="Node3D"]
script = ExtResource("1")
[node name="Cam" type="Camera3D" parent="."]
current = true
[node name="Box" type="MeshInstance3D" parent="."]
position = Vector3(0,0,-4)
mesh = SubResource("Box")
[node name="Wall" type="StaticBody3D" parent="."]
position = Vector3(0,0,-4)
[node name="Col" type="CollisionShape3D" parent="Wall"]
shape = SubResource("Shape")
[node name="Actor" type="CharacterBody3D" parent="."]
[node name="Press" type="Button" parent="."]
offset_right = 110.0
offset_bottom = 41.0
text = "Check In"
[node name="Display" type="Label" parent="."]
offset_top = 65.0
offset_right = 155.0
offset_bottom = 115.0
text = "Ready"
`);
  write('main.gd',`
extends Node3D
var visits := 0
var input_seen := 0
func _ready():
    $Press.pressed.connect(func(): visits += 1)
    print("Direct studio fixture is ready")
func _input(event):
    if event.is_action_pressed("ui_right"):
        input_seen += 1
`);
  write('actor.gd','class_name DirectStudioActor\nextends Node3D\nvar movement := 42');
  write('other.tscn','[gd_scene format=3]\n[node name="Room" type="Node3D"]');
  write('gold.tres','[gd_resource type="StandardMaterial3D" format=3]\n[resource]\nalbedo_color = Color(1, 0.7, 0.1, 1)');
  const actorHash=sha(path.join(project,'actor.gd'));
  const hash=sha(origin);
  const p={project_path:project,timeout:85000};
  install(p);
  const key=randomBytes(32).toString('hex');
  process.env.GP_EMBEDDED_MCP=mode;
  process.env.GP_EMBEDDED_BEARER=key;
  let game;
  try{
   game=await execute('editor.launch',{...p,wait:true,lsp_port:17572,dap_port:17593});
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
    body:JSON.stringify({jsonrpc:'2.0',method,...(notification?{}:{id:++id}),params}),signal:AbortSignal.timeout(23000)});
   ok('separate token '+label,(await post('editor.status',{}, {},'/rpc')).status===401);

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
    result.tools=tools.map(x=>x.name).sort();
    ok('studio inventory with no eval or command execution',tools.length===62&&!result.tools.some(n=>/eval|exec/.test(n)));
    assert(init.capabilities.resources&&init.capabilities.prompts);
    result.resources=(await req('resources/list')).result.resources.map(x=>x.uri);
    for(const uri of result.resources){
      const response=await req('resources/read',{uri});
      const data=response.result.contents[0];
      assert.equal(data.uri,uri);assert.equal(data.mimeType,'application/json');assert(JSON.parse(data.text));
    }
    assert.deepEqual((await req('resources/templates/list')).result.resourceTemplates,[]);
    assert.equal((await req('resources/read',{uri:'file:///outside'})).error.code,-32002);
    result.prompts=(await req('prompts/list')).result.prompts.map(x=>x.name);
    for(const name of result.prompts){
      const v=(await req('prompts/get',{name,arguments:{target:'Actor'}})).result;
      assert(v.messages[0].content.text.includes('Actor'));
    }
    ok('six real resources, six prompts and strict URI lookup',result.resources.length===6&&result.prompts.length===6);
    const call=(name,args={})=>req('tools/call',{name:'godot_'+name,arguments:args});
    const get=async(name,args={})=>{
      result.last=name;
      const reply=await call(name,args);
      if(!reply.result||reply.result.isError)throw Error('direct '+name+' '+JSON.stringify(reply).slice(0,420));
      const r=reply.result.structuredContent;assert.deepEqual(r,JSON.parse(reply.result.content[0].text));
      called.add('godot_'+name);return r;
    };
    const fail=async(name,args,code)=>{
      const reply=await call(name,args);
      assert.equal(reply.result?.structuredContent?.errorCode,code,JSON.stringify(reply).slice(0,370));
    };
    const state=()=>get('state');
    const revision=async()=>(await state()).revision;
    const modeState=await state();
    ok('studio capability opt-in',modeState.writes&&modeState.play&&modeState.revision);
    const projectInfo=modeState.project_info;
    ok('Startup context includes title, entry, rendering and viewport',projectInfo.title==='Pipeline Lab'&&projectInfo.main_path==='res://main.tscn'&&projectInfo.engine&&projectInfo.viewport.join(',')==='420,260'&&projectInfo.renderer==='gl_compatibility');
    const diag=await get('doctor');
    result.version=diag.engine;
    ok('engine and project',diag.tools===62&&diag.studio&&diag.scene==='res://main.tscn');
    ok('scene inspection',(await get('scene')).tree.name==='Main'&&(await get('node',{path:'Box'})).class==='MeshInstance3D');
    ok('editor image',(await get('view',{max_resolution:300})).width>0);
    const files=(await get('resources',{ext:'tscn'})).files;
    ok('assets and directory',files.includes('res://other.tscn')&&(await get('directory')).items.some(i=>i.path.endsWith('gold.tres')));
    ok('api lookup',(await get('api',{class:'Node3D',query:'translate'})).count>0);
    ok('method lookup',(await get('find_methods',{query:'translate',class:'Node3D'})).matches.some(i=>i.method==='translate'));
    ok('overview stats',(await get('statistics')).classes.MeshInstance3D===1);
    ok('non-sensitive project setting',(await get('project_setting',{key:'application/config/name'})).value==='Pipeline Lab');
    await fail('project_setting',{key:'application/secret'},'INVALID_ARGUMENT');
    ok('input bindings',(await get('input_map',{query:'ui_accept'})).actions.length>0);
    const file='res://main.tscn';
    ok('engine dependencies',(await get('dependencies',{file})).items.some(x=>x.path==='res://main.gd'&&x.exists));
    const ident=await get('uid',{value:'res://actor.gd'});
    ok('asset UID resolves',ident.uid.startsWith('uid://')&&(await get('uid',{value:ident.uid})).path==='res://actor.gd');
    ok('text search',(await get('search_files',{query:'movement := 42',ext:'gd'})).matches.some(m=>m.file==='res://actor.gd'&&m.line===3));
    const script={file:'res://actor.gd'};
    ok('read saved source and digest',(await get('source',script)).sha256===actorHash);
    for(const file of ['res://../file.gd','res://.godot/cache.gd','user://outside.gd','res://main.gd:other.gd'])await fail('source',{file},'INVALID_ARGUMENT');
    ok('refuse non-project paths',true);
    const temporary='class_name DirectStudioActor\nextends Node3D\nvar movement := 88\n';
    ok('validate named draft without changing the original resource',(await get('script_validate',{...script,text:temporary})).valid);
    ok('validate source',(await get('script_validate',script)).valid);
    await fail('script_validate',{...script,text:'extends Node\nvar ='},'COMPILATION_ERROR');
    ok('reject invalid GDScript without writing',sha(path.join(project,'actor.gd'))===actorHash);
    ok('diagnostic reads',Array.isArray((await get('dialogs')).dialogs)&&!!(await get('logs'))&&!!(await get('activity')).records);
    const mesh=()=>get('mesh_info',{path:'Box'});
    ok('3D mesh inventory',(await mesh()).items[0].triangles===12);
    const find=async query=>(await get('find_nodes',{query})).items;
    ok('find and select',(await find('Actor')).some(x=>x.path==='Actor')&&(await get('select',{paths:['Box']})).count===1);
    const disk=await get('scene_file');
    ok('check clean scene disk hash',disk.sha256===hash);
    await get('open_scene',{file:'res://other.tscn'});
    await get('open_scene',{file});
    ok('activate saved scenes',(await state()).scene===file);
    const commit=async(op,args)=>{
      const rev=await revision();
      const preview=await get(op,args);
      assert.equal(preview.applied,false,op+' preview');
      assert.equal(preview.revision,rev,op+' changed in preview');
      const changed=await get(op,{...args,revision:rev,apply:true});
      assert.equal(changed.applied,true,'apply '+op);
      return changed;
    };
    const batch={steps:[{op:'create',type:'Node3D',name:'FixtureWing'}]};
    const first=await commit('batch',batch);
    const undo=async()=>get('history',{revision:await revision(),action:'undo'});
    await undo();
    ok('undo removes local child',(await find('FixtureWing')).length===0);
    await get('history',{action:'redo',revision:await revision()});
    const name=await commit('rename',{path:'FixtureWing',name:'Wing'});
    await fail('move',{path:'Wing',index:0,revision:first.revision,apply:true},'CONFLICT');
    ok('stale edit refused',name.path==='Wing');
    const clone=await commit('duplicate',{path:'Wing',name:'Room'});
    assert.equal(clone.path,'Room');
    ok('sibling order',(await commit('move',{path:'Room',index:1})).index===1);
    assert.equal((await commit('reparent',{path:'Room',parent:'Wing'})).path,'Wing/Room');
    await fail('reparent',{path:'Wing',parent:'Wing/Room'},'INVALID_ARGUMENT');
    ok('hierarchy and cycle rejection',true);
    await commit('instance',{file:'res://other.tscn',parent:'Wing',node_name:'Linked',pos:[1,2,3]});
    await commit('recipe',{name:'interaction3d',node_name:'Trigger',parent:'Wing'});
    ok('linked scene and recipe',(await find('Trigger')).length>=1);
    const link={source:'Press',signal:'pressed',target:'Display',method:'hide'};
    await commit('connect',link);
    ok('persistent signal graph',(await get('signals')).items.some(x=>x.method==='hide'&&x.persistent));
    await commit('disconnect',link);
    ok('remove connection',!(await get('signals')).items.some(x=>x.method==='hide'));
    await commit('attach_script',{path:'Wing/Room',...script});
    ok('attach compatible script',(await find('Room')).some(x=>x.script===script.file));
    await commit('assign_resource',{path:'Box',prop:'material_override',file:'res://gold.tres'});
    ok('material on mesh',(await mesh()).items[0].materials[0].file==='res://gold.tres');
    await fail('save_scene',{expected:'outdated'},'CONFLICT');
    const saved=await commit('save_scene',{expected:disk.sha256});
    ok('verified disk backup before save',sha(saved.backup)===hash&&saved.after===sha(origin)&&saved.after!==hash);
    const serialized=fs.readFileSync(origin,'utf8');
    assert(serialized.includes('Wing/Room')||serialized.includes('parent="Wing"'));
    ok('saved scene retains linked assets',serialized.includes('gold.tres')&&serialized.includes('other.tscn')&&serialized.includes('actor.gd'));
    await get('rescan');
    await until(async()=>!(await get('doctor')).scanning,10000);
    const launch=await get('game_start',{confirm:true});
    child=launch.pid;
    const instance=launch.instance;
    const live=(op,args={})=>get('game_'+op,{instance,...args});
    await until(async()=>{const current=await get('game_status');assert(current.state!=='stopped');return current.ready&&current.frame>=4},25000);
    await fail('batch',batch,'BUSY');
    ok('no concurrent scene edit during preview',(await live('wait',{path:'Wing/Linked'})).name==='Linked');
    await fail('game_wait',{instance,path:'Missing',timeout_ms:40},'NOT_FOUND');
    await live('pause',{enabled:true});
    const snap=await live('view',{max_resolution:500});
    ok('live tree, pixels, UI',(await live('tree',{query:'Box'})).nodes.length===1&&snap.width>0&&(await live('ui')).controls.length>=1);
    const pixel=await live('project',{path:'Box'});
    assert(pixel.in_frustum&&!pixel.behind);
    const pick=await live('pick',{x:Math.round(pixel.pixel[0]),y:Math.round(pixel.pixel[1])});
    ok('camera projection and physics pick',pick.hit&&pick.path.endsWith('/Wall'));
    const probe=await live('probe',{path:'Box'});
    ok('game mesh visibility',probe.camera_check.candidates===1&&probe.triangles===12);
    ok('character contacts',Array.isArray((await live('contacts',{path:'Actor'})).contacts));
    await live('pause',{enabled:false});
    await live('click',{path:'Press'});
    await live('input',{action:'ui_right',mode:'hold',duration_ms:60});
    await live('pause',{enabled:true});
    await live('step',{frames:5});
    const visits=await live('get',{path:'.',prop:'visits'});
    ok('UI changed a live property',visits.value===1&&(await live('assert',{path:'.',prop:'visits',expected:1})).passed);
    await fail('game_assert',{instance,path:'.',prop:'visits',expected:2},'ASSERTION_FAILED');
    const logs=await call('game_logs',{instance});
    assert(logs.result&&!logs.error&&(!logs.result.isError||logs.result.structuredContent.errorCode==='UNAVAILABLE'));
    called.add('godot_game_logs');
    ok('perf counters and log availability',Number.isFinite((await live('perf')).draw_calls));
    await live('stop');
    await until(async()=>!alive(child)&&(await get('game_status')).state==='stopped',10000);
    child=null;
    await get('script_open',script);
    const buf=await until(async()=>{const s=await get('script_buffer');return s.active&&s.path===script.file&&s},6000);
    const args={...script,before:'movement := 42',after:'movement := 77',expected:buf.hash};
    await fail('script_patch',{...args,expected:'stale'},'CONFLICT');
    await fail('script_patch',{...args,after:'='},'COMPILATION_ERROR');
    assert.equal((await get('script_patch',args)).applied,false);
    const changed=await get('script_patch',{...args,apply:true});
    assert(changed.applied&&changed.hash!==buf.hash);
    const reverted=await get('script_patch',{...args,before:args.after,after:args.before,expected:changed.hash,apply:true});
    ok('validated editor patch and restoration',reverted.hash===buf.hash&&sha(path.join(project,'actor.gd'))===actorHash);
    assert.deepEqual([...called].sort(),result.tools);
    ok('all advertised studio tools exercised',called.size===62);
  }finally{
   if(child&&alive(child))await execute('editor.stop',p).catch(()=>{});
   let stopped=await execute('editor.quit',p).catch(()=>null);
   // A failing test may leave its own generated scene dirty.
   if(!stopped?.stopped&&endpoint(p,'editor')?.pid===pid&&path.basename(project).startsWith('gp-lab-')){
     await execute('editor.save_scene',p).catch(()=>null);
     stopped=await execute('editor.quit',p).catch(()=>null);
   }
   if(stopped?.stopped)pid=null;
   if(child)await until(()=>!alive(child),10000).catch(()=>{});
  }
  assert(!pid);assert(!child||!alive(child));
  const log=fs.readFileSync(path.join(project,'.godot','godot_pipeline_editor.log'),'utf8');
  const unexpected=log.split(/\r?\n/).filter(l=>l.startsWith('SCRIPT ERROR:')&&!l.includes('Parse Error:'));
  assert.deepEqual(unexpected,[]);
  ok('no runtime errors during nested editor activity',true);
  removeFixture(project);
  result.ok=true;
}catch(e){result.error=e.stack;result.project=project;result.pid=pid;process.exitCode=1}
finally{
 result.called=[...called].sort();
 report('direct_studio',result);
 console.log(JSON.stringify({ok:result.ok,checks:checks.length,tools:called.size,last:result.last,error:result.error,project:result.project}));
}
