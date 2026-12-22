// Read the same real scene through three MCP entry points. There is an
// intentional runtime-only child. Never operate on a pre-existing project.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,report,fixture,removeFixture,stopOwned} from './testkit.mjs';
import {install,alive,endpoint} from '../lib/config.mjs';
import {cli} from '../lib/commands.mjs';
import {rpc,stop} from '../lib/bridge-client.mjs';
import {sha} from '../lib/studio/util.mjs';
const state={ok:false,checks:[],started:new Date().toISOString()};
function check(label,x){assert(x,label);state.checks.push(label)}
const main='res://main.tscn',script='res://main.gd';
const project=fixture('extends Node3D\nfunc _ready()->void:\n    var b := Marker3D.new()\n    b.name = "OnlyLive"\n    add_child(b)\n');
const p={project_path:project,timeout:90000};
const t=path.join(project,'main.tscn');
fs.writeFileSync(t,['[gd_scene format=3]','[ext_resource type="Script" path="res://main.gd" id="1"]',
 '[node name="Main" type="Node3D"]','script = ExtResource("1")',
 '[node name="Corridor" type="Node3D" parent="."]','[node name="Junction" type="Marker3D" parent="Corridor"]',''].join('\n'));
const initial=sha(t),owned=new Map(),key='topology';
const config={GP_PROFILE:'full',GP_DISCOVERY:'full',GP_TOOLSETS:''};
const c=new Client(project,config),reader=new Client(project,{...config,GP_PROFILE:'read'});
const fields=['path','class','depth','script','declared','declared_script'];
const select={fields,format:'array',order_by:[{field:'path'}]};
const editor=(client,more={},expected)=>client.call('workshop',{op:'state',options:{source_scene:main,select,...more},timeout:30000},expected);
const runtime=(client,more={},expected)=>client.call('world',{op:'inspect',instance:key,options:{source_scene:main,select,...more},timeout:30000},expected);
const equal=assert.deepEqual;
let pid;
async function release(){
 if(pid&&alive(pid)){
  assert.equal(endpoint(p,'editor')?.pid,pid);
  const res=await stop(p,'editor');assert(!res.forced);
 }
}
try{
 assert(install(p).enabled);await c.init();await reader.init();
 const disk=await reader.call('project',{op:'inspect',options:{path:main,select}});
 state.static=disk;
 check('3 declared scene nodes',disk.examined===3&&disk.source.matched_paths===3&&disk.source.missing===0&&disk.rows[0][3]===script);
 const boot=await cli(['--project-path',project,'--timeout','90000','editor','launch','--lsp-port','17465','--dap-port','17466','--wait']);
 assert(!boot.reused);pid=boot.pid;state.editor_pid=pid;
 if(boot.scene!==main)await rpc(p,'editor','editor.open_scene',{path:main});
 const e=await editor(c),e2=await editor(reader);
 equal(e.rows,disk.rows);equal(e2.rows,e.rows);
 state.editor=e;
 check('Clean editor and read-only client agree with the declared tree',e.role==='editor'&&e.examined===3&&e.source.class_mismatches===0&&e.source.missing===0);
 const liveState=await c.call('workshop',{op:'state'});
 check('Normal state tool remains intact',liveState.scene===main||liveState.open_scenes?.includes(main));
 const limited=await editor(c,{max_depth:1});
 check('Editor depth cap reports omitted child',limited.tree_truncated&&limited.examined===2);
 await editor(c,{expected_snapshot:limited.snapshot},'CONFLICT');
 check('Cross-snapshot editor page refused',true);
 await release();
 check('Owned editor closed and scene bytes retained',!alive(pid)&&sha(t)===initial);
 const boot2=await c.runtime(key,'launch',{wait:true,start_paused:true,seed:2026,max_fps:60,timeout:90000});
 assert(!boot2.reused);owned.set(key,boot2.pid);state.game_pid=boot2.pid;
 assert(boot2.paused&&boot2.ready);
 const launched=await runtime(c);state.runtime=launched;
 const page=await runtime(reader,{limit:1,offset:3,expected_snapshot:launched.snapshot});
 check('Dynamic child has no false source',launched.examined===4&&launched.source.matched_paths===3&&launched.source.unmatched===1&&page.returned===1&&page.rows[0][0]==='/Main/OnlyLive'&&page.rows[0][4]===false);
 equal(launched.rows.slice(0,3),disk.rows);
 const subtree=await reader.call('world',{op:'inspect',instance:key,options:{root:'/root/Main/Corridor',select:{fields:['engine_path','declared','index']}}});
 check('Arbitrary subtree retains absolute engine paths',subtree.examined===2&&subtree.rows[1].engine_path==='/root/Main/Corridor/Junction'&&subtree.rows[1].declared===null);
 const total=await runtime(c,{select:{group_by:['class'],order_by:[{field:'class'}]}});
 equal(total.rows,[{class:'Marker3D',count:2},{class:'Node3D',count:2}]);
 check('Live grouping with two classes',total.snapshot===launched.snapshot);
 await runtime(c,{expected_snapshot:e.snapshot},'CONFLICT');
 check('Editor snapshot cannot page runtime data',true);
 const tick=await c.runtime(key,'time',{op:'step',kind:'physics',frames:3});
 const later=await runtime(c,{expected_snapshot:launched.snapshot});
 check('Stable structure after three physics frames',tick.frames===3&&later.snapshot===launched.snapshot);
 const shut=await c.runtime(key,'stop',{});
 check('Runtime exited cleanly',shut.stopped&&!shut.forced);owned.delete(key);
 check('No edit to the project scene',sha(t)===initial);
 state.ok=true;
}catch(e){state.failure={code:e.errorCode,stack:e.stack,details:e.details};console.error(JSON.stringify(state.failure).slice(0,850));process.exitCode=1}
finally{
 try{await release();await stopOwned(project,owned)}
 finally{
  await c.close();await reader.close();state.finished=new Date().toISOString();report('live_nodes',state);console.log('live_nodes',state.ok,state.checks.length);
  if(!endpoint(p,'editor')&&!endpoint({...p,instance:key},'runtime'))removeFixture(project);
 }
}
