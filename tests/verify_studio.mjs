import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Client,fixture,removeFixture,report} from './testkit.mjs';
import {godot} from '../lib/config.mjs';
import {sha} from '../lib/studio/util.mjs';
import {commit} from '../lib/studio/journal.mjs';
import {recipes} from '../lib/studio/engine-edits.mjs';
import {decode as decodeProfile} from '../lib/studio/profile.mjs';

if(process.argv[2]==='--interrupt'){
 const p={project_path:process.argv[3]};
 assert(path.basename(p.project_path).startsWith('gp-lab-'));
 const main=path.join(p.project_path,'main.gd');
 commit(p,[{path:'main.gd',expected:sha(main),data:Buffer.from('extends Node\n# interrupted\n')},{path:'post.gd',expected:null,data:Buffer.from('extends Node\n')}],{apply:true,interruptAfter:n=>{if(n===1)process.exit(78)}});
 throw Error('Interruption failed');
}
const dir=fixture('extends Node\nsignal entry\nfunc test_call(): pass\n');
const file=k=>path.join(dir,k),write=(k,v)=>fs.writeFileSync(file(k),v),read=k=>fs.readFileSync(file(k),'utf8');
const src=fixture('extends EditorPlugin\n');
const checks=[];
const proof=(name,v)=>{assert(v,name);checks.push(name)};
const c=new Client(dir);
const call=(op,options={},error)=>c.call('project',{op,options,timeout:60000},error);
try{
 await c.init();
 // Deliberately inconsistent cumulative packet. The same frames must
 // determine both the reported script budget and the function ranking.
 const trace={duration_ms:40,native:true,hardware:[],visual:[],messages:{'servers:profile_frame':2},
  signatures:{1:'res://game.gd::9::tick',2:'res://addons/godot_pipeline/runtime_bridge.gd::2::poll'},
  total:[5,.02,0,0,0,4.001,0,10,2,2,4,4,0,1,2,.001,.001,0],
  frames:[[4,.02,0,0,0,.002],[5,.02,0,0,0,.001]],
  sampled:{1:[2,.002,.003,0,2,.001],2:[2,.001,.001,0,2,.001]},
  sampled_frames:2,schema_errors:0,time_mismatches:0,at_limit:0};
 const profile=decodeProfile(trace,10);
 proof('sampled function time vs debugger aggregate',profile.summary.script_ms===3&&profile.top[0].name===trace.signatures[1]&&profile.summary.accumulated_ms===4001&&
  profile.summary.warnings.includes('ACCUMULATED_DIFFERS_FROM_FRAMES')&&profile.game.length===1&&profile.full_report.accumulated_functions.length===2);
 assert.throws(()=>decodeProfile({...trace,sampled:{1:trace.sampled[1]}},10),/inconsistent/);
 assert.throws(()=>decodeProfile({...trace,schema_errors:1},10),/reconcile/);
 proof('reject incomplete profile frames',true);
 const prompts=await c.request('prompts/list');
 const preview=await c.request('prompts/get',{name:prompts.prompts[0].name,arguments:{path:'res://scene.tscn'}});
 proof('prompt catalog',prompts.prompts.length===recipes.length&&preview.messages[0].content.text.includes('"apply":false'));
 // The engine is the parser for the events and also the independent reader
 // of the actual installed project.godot.
 const settings='project.godot',cfg=file(settings),config0=read(settings);
 const action=(params={})=>({op:'input_action',name:'interact',...params});
 const applyKeys=(steps,apply=false,error,expected=sha(cfg),others=[])=>call('engine_batch',{scenes:[{path:'res://project.godot',steps,expected},...others],apply},error);
 const starter=action({events:[{physical_keycode:'E'},{physical_keycode:69},{joy_button:0},{mouse_button:1}],deadzone:.4});
 const peek=await applyKeys([starter]);
 proof('input action preview and dedupe',!peek.applied&&peek.verified[0].changes[0].after===3&&read(settings)===config0);
 const createInput=await applyKeys([starter],true);
 proof('input section created without replacing settings',createInput.applied&&read(settings).startsWith(config0)&&read(settings).match(/^\[input\]/gm).length===1);
 const firstInput=read(settings);
 const extra=action({events:[{physical_keycode:'F'},{physical_keycode:'E'},{physical_keycode:'E',shift:true},{keycode:'Space'},{joy_axis:2,direction:-1}]});
 const mergeInput=await applyKeys([extra,action({name:'巡查',events:[{keycode:'R',ctrl:true}]})],true);
 proof('binding merge preserves 3 and adds 4',mergeInput.verified[0].changes[0].before===3&&mergeInput.verified[0].changes[0].after===7&&read(settings).match(/^interact=/gm).length===1);
 const probe=file('input_test.gd');
 write('input_test.gd',['extends SceneTree','func _initialize():','\tInputMap.load_from_project_settings()',
 '\tvar events = InputMap.action_get_events("interact")',
 '\tvar data = [events.size(),events[0].physical_keycode,events[1].button_index,events[2].button_index,events[3].physical_keycode,events[4].shift_pressed,events[5].keycode,events[6].axis,events[6].axis_value,InputMap.has_action("巡查"),InputMap.action_get_deadzone("interact")]',
 '\tprint("INPUT_HANDLES ",JSON.stringify(data))','\tquit()',''].join('\n'));
 const readKeys=spawnSync(godot({}),['--headless','--path',dir,'--script',probe],{timeout:30000,encoding:'utf8',windowsHide:true});
 const observed=JSON.parse(/INPUT_HANDLES (\[.*\])/.exec(readKeys.stdout)?.[1]??'null');
 proof('fresh process reads real InputMap values',readKeys.status===0&&observed&&JSON.stringify(observed.slice(0,10))===JSON.stringify([7,69,0,1,70,true,32,2,-1,true])&&Math.abs(observed[10]-.4)<1e-6);
 fs.unlinkSync(probe);
 const mergedInput=read(settings);
 const noop=await applyKeys([extra],true);
 proof('idempotent merge has no write',noop.unchanged&&read(settings)===mergedInput);
 for(const a of [action({events:[{keycode:'A',mouse_button:1}]}),action({events:[{joy_axis:1,direction:0}]}),action({events:[{keycode:'B',ctrl:'yes'}]}),action({events:[],deadzone:1.5}),action({name:'bad\n[rendering]',deadzone:1})])
  await applyKeys([a],true,'INVALID_ARGUMENT');
 await applyKeys([starter,starter],true,'INVALID_ARGUMENT');
 await applyKeys([starter],true,'CONFLICT','stale');
 await applyKeys([action({events:[{keycode:'not_a_real_godot_key_xyz'}]})],true,'SCENE_EDIT');
 await applyKeys([starter],true,'SCENE_EDIT',sha(cfg),[{path:'res://broken.tscn',root_type:'Node',steps:[{op:'set',key:'missing_property',value:1}]}]);
 proof('invalid action and mixed transaction refuse partial edits',read(settings)===mergedInput&&!fs.existsSync(file('broken.tscn')));
 const fewer=await applyKeys([action({mode:'remove',events:[{physical_keycode:'E'}]}),action({name:'巡查',mode:'delete'})],true);
 proof('remove one key leaves the modified variant',fewer.verified[0].changes[0].after===6&&!read(settings).includes('巡查')&&/"shift_pressed":\s*true/.test(read(settings)));
 const swap=await applyKeys([action({mode:'replace',events:[{mouse_button:3}]})],true);
 proof('explicit replacement',swap.verified[0].changes[0].after===1);
 for(const tx of [swap,fewer,mergeInput])await call('rollback',{id:tx.id,apply:true});
 proof('exact merge rollback',read(settings)===firstInput);
 await call('rollback',{id:createInput.id,apply:true});
 proof('exact project settings rollback',read(settings)===config0);
 const reference=(firstInput.trimEnd()+'\n; keep this line\n[debug]\nsettings/keep=true\n').replace(/\r?\n/g,'\r\n');
 write(settings,reference);
 const combined=await applyKeys([extra],true,undefined,sha(cfg),[{path:'res://mapped.tscn',root_type:'Node2D',steps:[]}]);
 proof('CRLF and out-of-action comments retained in mixed transaction',combined.applied&&combined.files.length===2&&!/(?<!\r)\n/.test(read(settings))&&read(settings).endsWith('; keep this line\r\n[debug]\r\nsettings/keep=true\r\n'));
 await call('rollback',{id:combined.id,apply:true});
 proof('scene and input map roll back together',read(settings)===reference&&!fs.existsSync(file('mapped.tscn')));
 const malformed=reference.replace('[input]','[input]\r\ninteract={"deadzone":0.3,"events":[]}');
 write(settings,malformed);
 await applyKeys([extra],true,'INVALID_ARGUMENT');
 proof('reject duplicate existing action',read(settings)===malformed);
 const legacyConfig=config0+'\n[input]\nmove_forward={\n"deadzone":0.2,\n"events": [Object(InputEventKey,"device":-1,"keycode":87,"physical_keycode":87,"unicode":119)]\n}\n';
 write(settings,legacyConfig);
 const same=await applyKeys([action({name:'move_forward',events:[{keycode:'W'}]})],true);
 proof('legacy mixed key fields follow Godot logical key priority',same.unchanged&&same.verified[0].changes[0].after===1&&read(settings)===legacyConfig);
 const distinctKey=await applyKeys([action({name:'move_forward',events:[{physical_keycode:'W'}]})]);
 proof('an explicitly physical binding is distinct',distinctKey.verified[0].changes[0].after===2&&read(settings)===legacyConfig);
 await applyKeys([action({name:'move_forward',events:[{keycode:'E',device:null}]})],true,'INVALID_ARGUMENT');
 write(settings,config0);
 const first=await call('index',{include_files:true});
 proof('index',first.summary.nodes===1&&first.files.some(x=>x.path==='res://main.tscn'));
 proof('impact',(await call('impact',{path:'main.gd'})).incoming===2);
 proof('search',(await call('search',{query:'test_call',definitions_only:true})).count===1);
 proof('analysis',(await call('analyze')).summary.reachable>=2);
 proof('inspect',(await call('inspect',{path:'main.tscn'})).nodes[0].name==='Main');
 const initial=sha(file('main.gd')),edits=[{op:'write',path:'main.gd',text:'extends Node\n# second\n'}];
 proof('dry run',!(await call('batch',{edits})).applied&&sha(file('main.gd'))===initial);
 await call('batch',{edits,apply:true},'EXPECTED_HASH');
 await call('batch',{edits:[{...edits[0],expected:'0'.repeat(64)}],apply:true},'CONFLICT');
 for(const target of ['../outside.gd','res://.godot/malformed.gd','res://ADDONS/GODOT_PIPELINE/bridge.gd','res://Export_Credentials.cfg'])await call('batch',{edits:[{...edits[0],path:target}],apply:true},'INVALID_ARGUMENT');
 await c.call('project',{op:'index',report_path:file('project_data.json')},'INVALID_ARGUMENT');
 proof('path and hash guards',!fs.existsSync(file('project_data.json'))&&sha(file('main.gd'))===initial);
 const tx=await call('batch',{edits:[{...edits[0],expected:initial}],apply:true});
 proof('commit',tx.applied&&read('main.gd')===edits[0].text);
 const back=await call('rollback',{id:tx.id,apply:true});
 proof('rollback',back.recovered[0].applied&&sha(file('main.gd'))===initial);
 for(const drift of [false,true]){
  const r=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--interrupt',dir],{windowsHide:true});
  assert.equal(r.status,78,String(r.stderr));
  const pending=(await call('history')).history.find(x=>x.status==='prepared');
  proof('process exited mid-commit '+drift,pending&&read('main.gd').includes('interrupted')&&!fs.existsSync(file('post.gd')));
  const args={id:pending.id,apply:true};
  if(drift){
   const ours=read('main.gd');
   write('main.gd','extends Node\n# user work\n');
   await call('recover',args,'CONFLICT');
   proof('quarantine',read('main.gd').includes('user work')&&(await call('history')).history.find(x=>x.id===args.id)?.status==='quarantined');
   write('main.gd',ours);
  }
  const restored=await call('recover',args);
  proof('recovered '+drift,restored.recovered[0].status==='rolled_back'&&sha(file('main.gd'))===initial);
 }
 const a='uid://b1111',b='uid://b2222';
 write('main.gd.uid',a+'\n');write('other.gd','extends Node\n');write('other.gd.uid',b+'\n');
 write('refs.cfg','\uFEFFa="'+a+'"\nb="'+b+'"\n');
 proof('uid by sidecar',(await call('uid',{path:'main.gd'})).uid===a);
 await call('uid_batch',{changes:[{uid:a,new_uid:b}],apply:true},'INVALID_ARGUMENT');
 const u=await call('uid_batch',{changes:[{uid:a,new_uid:b},{uid:b,new_uid:a}],apply:true});
 proof('atomic UID swap',u.files.length===3&&read('refs.cfg')==='\uFEFFa="'+b+'"\nb="'+a+'"\n');
 await call('rollback',{id:u.id,apply:true});
 proof('uid revert',read('main.gd.uid')===a+'\n');
 const addonDir=path.join(src,'probe');fs.mkdirSync(addonDir);
 fs.writeFileSync(path.join(addonDir,'plugin.cfg'),'[plugin]\nname="Probe"\nscript="probe.gd"\n');
 fs.writeFileSync(path.join(addonDir,'probe.gd'),'@tool\nextends EditorPlugin\n');
 const plugin=(action,o={},err)=>call('addon',{action,name:'probe',apply:true,...o},err);
 const installed=await plugin('install',{source:addonDir});
 proof('addon installation',installed.after.installed&&!installed.after.enabled);
 proof('addon enable',(await plugin('enable')).after.enabled);
 proof('addon disable',!(await plugin('disable')).after.enabled);
 await plugin('remove',{expected:'bad'},'CONFLICT');
 fs.writeFileSync(path.join(addonDir,'probe.gd'),'@tool\nextends EditorPlugin\n# v2\n');
 const update=await plugin('update',{source:addonDir,expected:installed.after.digest});
 proof('addon update',update.after.digest!==installed.after.digest);
 const removed=await plugin('remove',{expected:update.after.digest});
 proof('addon removal',!removed.after.installed);
 const scenes=recipes.map(r=>({path:"res://recipes/"+r.name+(r.kind==="scene"?".tscn":".tres"),recipe:r.name,params:{}}));scenes.push({path:"res://recipes/check.tscn",root_type:"Node3D",steps:[{op:"create",type:"Node3D",name:"Parent"},{op:"create",type:"Node3D",name:"Child",props:{position:{type:"Vector3",args:[2,3,4]}}},{op:"duplicate",node:"Child",name:"Backup"},{op:"reparent",node:"Child",parent:"Parent"},{op:"set",node:"Parent/Child",key:"visible",value:false},{op:"group",node:"Parent",name:"TestGroup"},{op:"rename",node:"Backup",name:"OldBackup"},{op:"delete",node:"OldBackup"},{op:"instance",name:"CameraRig",file:"res://recipes/studio3d.tscn"},{op:"create",name:"Player",type:"AnimationPlayer"},{op:"animation",node:"Player",name:"Slide",length:1,track:"Parent:position:x",keys:[{time:0,value:0},{time:1,value:2}]}]});
 const recipe=await call('engine_batch',{scenes,apply:true});
 proof('editor-free create, save and reload '+scenes.length+' assets',recipe.verified.length===scenes.length&&recipe.files.every(e=>fs.existsSync(file(e.path.slice(6)))));
 const native=await call('analyze',{engine_dependencies:true});
 proof('native dependency graph',native.summary.native.complete&&native.summary.native.scanned>=scenes.length&&native.summary.native.references>0);
 write('pending.glb','pending import');
 const sparse=await call('index',{engine_dependencies:true});
 proof('incomplete import status',!sparse.summary.native.complete&&sparse.summary.native.skipped[0]==='res://pending.glb');
 fs.unlinkSync(file('pending.glb'));
 const mesh={path:'res://recipes/library.tres',items:[{id:4,file:'res://recipes/body3d.tscn',name:'Ward',collision:'trimesh'}]};
 await call('mesh_library',{...mesh,items:[mesh.items[0],mesh.items[0]]},'INVALID_ARGUMENT');
 await call('mesh_library',{...mesh,items:[{...mesh.items[0],replace:'false'}]},'INVALID_ARGUMENT');
 const lib=await call('mesh_library',{...mesh,apply:true});
 const item=lib.verified[0].items[0];
 proof('mesh library reload',item.id===4&&item.faces===12&&item.surfaces===1&&item.collision_shapes===1);
 const view=await call('mesh_library',{path:mesh.path});
 proof('read library without writing',view.unchanged&&!view.applied&&view.files[0].before===lib.files[0].after&&view.verified[0].items[0].name==='Ward');
 await call('mesh_library',{...mesh,apply:true,expected:view.files[0].before},'SCENE_EDIT');
 const patch=await call('mesh_library',{...mesh,apply:true,items:[{...mesh.items[0],replace:true,name:'Ward2',collision:'none'},{...mesh.items[0],id:8,collision:'convex'}],expected:view.files[0].before});
 proof('explicit replace clears stale collision and appends item',patch.verified[0].items.length===2&&patch.verified[0].items[0].collision_shapes===0&&patch.verified[0].items[1].collision_shapes===1);
 await call('rollback',{id:patch.id,apply:true});await call('rollback',{id:lib.id,apply:true});
 const visual={path:'res://recipes/shader.tres',mode:'spatial',steps:[{"op":"visual_node","id":2,"type":"VisualShaderNodeVec3Constant","props":{"constant":{"type":"Vector3","args":[0.45,0.74,0.95]}},"pos":[-420,60]},{"op":"visual_link","from":2,"from_port":0,"to":0,"to_port":0},{"op":"visual_group","id":3,"title":"Sky blue","members":[2],"pos":[-510,0]}]};
 await call('visual_shader',{...visual,steps:[{op:'visual_group',id:2,members:[2]}]},'INVALID_ARGUMENT');
 const graph=await call('visual_shader',{...visual,apply:true});
 const fr=graph.verified[0].graph[0];
 proof('shader graph + group reload',fr.stage===1&&fr.links[0].from_node===2&&fr.nodes.find(n=>n.id===2)?.frame===3&&Math.abs(fr.nodes.find(n=>n.id===2).constant.args[0]-.45)<.00001);
 const inspect=await call('visual_shader',{path:visual.path});
 proof('read graph without writing',inspect.unchanged&&!inspect.applied&&inspect.verified[0].graph[0].nodes.length===3);
 const graphEdit=await call('visual_shader',{path:visual.path,steps:[{...visual.steps[1],op:'visual_unlink'},{op:'visual_move',id:2,pos:[-180,0]},{op:'visual_set',id:2,key:'constant',value:{type:'Vector3',args:[.4,.5,.6]}}],expected:graph.files[0].after,apply:true});
 const adjusted=graphEdit.verified[0].graph[0];
 proof('edit shader nodes and unlink',!adjusted.links.length&&adjusted.nodes.find(n=>n.id===2).pos[0]===-180&&adjusted.nodes.find(n=>n.id===2).constant.args[1]===.5);
 await call('rollback',{id:graphEdit.id,apply:true});await call('rollback',{id:graph.id,apply:true});
 const undone=await call('rollback',{apply:true,id:recipe.id});
 proof('asset batch rollback',undone.applied&&recipe.files.every(e=>!fs.existsSync(file(e.path.slice(6)))));
 report('studio',{ok:true,checks,assets:recipe.verified});console.log('Studio verified',checks.length);
}catch(e){report('studio',{ok:false,checks,reason:e.stack,details:e.details});console.error(e,e.details);process.exitCode=1}
finally{await c.close();removeFixture(dir);removeFixture(src)}
