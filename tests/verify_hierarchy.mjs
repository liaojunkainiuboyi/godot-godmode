// No engine or source GLB mutation. Real GLB export and single / batch policy
// coverage is in verify_batch_compare. Here we exercise metadata edge cases.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,report,removeFixture,out} from './testkit.mjs';
import {layout,compareLayouts} from '../lib/studio/node-layout.mjs';
import {expand} from '../lib/studio/scene-graph.mjs';
import {sha} from '../lib/studio/util.mjs';
const r={started:new Date().toISOString(),ok:false,checks:[]};
const check=(text,ok)=>{assert(ok,text);r.checks.push(text)};
const project=fixture('extends Node\n'),p={project_path:project};
const file=n=>path.join(project,n+'.tscn');
const write=(n,s)=>fs.writeFileSync(file(n),'[gd_scene format=3]\n'+s.trim()+'\n',{flag:'wx'});
const ext=(n,id='e')=>'[ext_resource type="PackedScene" path="res://'+n+'.tscn" id="'+id+'"]';
const root='[node name="Origin" type="Node3D"]',inst='[node name="Again" parent="." instance=ExtResource("e")]';
const client=new Client(project,{GP_PROFILE:'full',GP_DISCOVERY:'full',GP_TOOLSETS:''});
const compact=new Client(project,{GP_PROFILE:'read',GP_DISCOVERY:'search',GP_TOOLSETS:''});
const inspect=(n,o={},expected,report_path)=>client.call('project',{op:'inspect',options:{path:'res://'+n+'.tscn',expand_instances:true,...o},report_path},expected);
const scene=(...nodes)=>({scene:0,scenes:[{nodes:[0]}],nodes});
const single={name:'Root',children:[1,2]},a={name:'A/B',mesh:2},b={name:'A~1B',camera:0};
const base=layout(scene(single,a,b));
const diff=(j,mode='ordered')=>compareLayouts(base,layout(j),mode);
try{
 const moved=scene({...single,children:[2,1]},a,b);
 check('Stable paths after node table reindexing',diff(scene({...single,children:[2,1]},b,a)).passed);
 const order=diff(moved);
 check('Order policy catches two moved slots',!order.passed&&order.paths_equal&&order.totals.moved_slots===2&&order.examples.reordered_parents[0].moves[0].from===1);
 check('Order drift still visible in path mode',diff(moved,'paths').passed&&!diff(moved,'paths').ordered_equal);
 check('Escaped names remain distinct',base.entries.map(x=>x.path).includes('/scenes/0/Root/A~1B')&&base.entries.some(x=>x.path.endsWith('/A~01B')));
 const changed=scene(single,a,{name:'New'});
 check('Renamed child is an addition and removal',!diff(changed,'paths').passed&&diff(changed,'paths').totals.missing===1&&diff(changed,'paths').totals.added===1);
 check('Report never hides a failed match',diff(changed,'report').passed&&!diff(changed,'report').paths_equal);
 check('Node role change',diff(scene(single,a,{name:b.name})).totals.changed_roles===1);
 check('Reparenting',!diff(scene({name:'Root',children:[1]},{...a,children:[2]},b)).paths_equal);
 for(const v of [scene(single,a,a),scene(single,a,{})]){
  const h=layout(v),d=compareLayouts(h,h,'paths');
  check('Ambiguous siblings cannot pass strict checks',d.paths_equal===null&&!d.passed&&!d.complete&&d.totals.ambiguous_parents===2);
 }
 const multi=layout({...scene(single,a,b),scenes:[{nodes:[0]},{nodes:[0]}]});
 check('Two scenes can share a root and still have distinct paths',multi.entries.length===8&&multi.checked_occurrences===6);
 check('Default scene change',!compareLayouts(multi,{...multi,default_scene:1},'paths').passed);
 check('Detached tree counted',layout(scene({name:'r'},a)).detached_roots===1);
 for(const bad of [scene({children:[0]}),scene({children:[9]}),scene({children:[1,1]},a),scene({children:[1,2]},{children:[2]},b),
  {nodes:[{children:[1]},{children:[0]}]}, {scene:1,scenes:[{}]}, {scenes:[{nodes:[1]}],nodes:[single,a,b]}, {nodes:null}]){
  assert.throws(()=>layout(bad),e=>e.errorCode==='INVALID_GLB');
 }
 check('Rejected 8 invalid graphs, including detached cycles',true);
 write('Base',root+'\n[node name="Mount" type="Node3D" parent="."]');
 write('Piece','[node name="Panel" type="Node3D"]\n[node name="灯" type="Marker3D" parent="."]');
 write('Display',[ext('Base','b'),ext('Piece'),'[node name="场景" instance=ExtResource("b")]',
 '[node name="Mount" parent="." index="0"]','[node name="View" parent="Mount" instance=ExtResource("e")]',
 '[node name="Copy" parent="." instance=ExtResource("e")]','text = "Multiline property', '[node name=\\"Pretend\\" type=\\"Node\\"]','line end"','; [node name="No"]'].join('\n'));
 write('Loop',ext('Loop')+'\n'+root+'\n'+inst);
 write('Gone',ext('Missing')+'\n'+root+'\n'+inst);
 write('Outside',ext('../escape')+'\n'+root+'\n'+inst);
 write('Hidden',ext('.godot/escape')+'\n'+root+'\n'+inst);
 write('Opaque',ext('Door').replace('.tscn','.glb')+'\n'+root+'\n'+inst);
 write('Placeholder',root+'\n[node name="Aux" parent="." instance_placeholder="res://Absent.tscn"]');
 write('Broken','[node name="X"');
 write('Repeat',root+'\n[node name="a" parent="." type="Node"]\n[node name="a" parent="." type="Node"]');
 write('Mystery',root+'\n'+inst);
 write('Stray',root+'\n[node name="x" type="Node" parent="Wrong"]');
 write('Stale',root);
 const snapshot=()=>Object.fromEntries(fs.readdirSync(project).filter(n=>n.endsWith('.tscn')).map(n=>[n,sha(path.join(project,n))]));
 const old=snapshot();
 await client.init();await compact.init();
 const x=await inspect('Display');
 assert.deepEqual(x.nodes.map(a=>a.path),['/场景','/场景/Mount','/场景/Mount/View','/场景/Mount/View/灯','/场景/Copy','/场景/Copy/灯']);
 check('Inherited root, overrides, repeated scene and ignored decoys',x.complete&&x.inputs_rechecked&&x.counts.files===3&&x.counts.expanded===3&&x.counts.nodes===6&&x.nodes[1].declarations.length===2);
 check('Origins preserved including nested type',x.nodes[3].declarations[0].source==='res://Piece.tscn'&&x.nodes[3].type==='Marker3D');
 const y=(await compact.request('tools/call',{name:'godot_dispatch',arguments:{route:'project.inspect',args:{project_path:project,options:{path:'res://Display.tscn',expand_instances:true}}}})).structuredContent;
 assert.deepEqual(x.nodes,y.nodes);
 check('Read-only compact dispatch preserves all paths',y.complete&&y.counts.issues===0);
 const manifest=path.join(out,'hierarchy-page.json');
 const page=await inspect('Display',{query:'灯',limit:1},undefined,manifest);
 const tail=await inspect('Display',{query:'灯',limit:1,offset:page.next_offset});
 check('Filtered pages and complete report',page.truncated&&page.matched===2&&page.next_offset===1&&!tail.truncated&&tail.next_offset===null&&tail.nodes[0].path!==page.nodes[0].path&&JSON.parse(fs.readFileSync(manifest)).nodes.length===2);
 check('Default inspection unchanged',!(await inspect('Display',{expand_instances:false})).sources);
 for(const [n,kind]of [['Loop','cycle'],['Gone','missing_scene'],['Placeholder','unsupported_instance'],['Mystery','unresolved_id'],['Stray','parent_not_declared']]){
  const d=await inspect(n);
  check('Unresolved '+kind,!d.complete&&d.issues[0].code===kind&&d.counts.issues===1);
 }
 const opaque=await inspect('Opaque');
 check('GLBs explicitly opaque',!opaque.complete&&opaque.counts.opaque===1&&opaque.nodes.length===2);
 for(const n of ['Repeat','Broken','Outside','Hidden'])await inspect(n,{},'INVALID_ARGUMENT');
 for(const o of [{expand_instances:1},{limit:0},{query:false},{offset:75001},{offset:1,expand_instances:false},{arbitrary:true},{path:'res://main.gd'}])await inspect('Display',o,'INVALID_ARGUMENT');
 check('Rejected duplicate paths, hidden paths, malformed files and invalid options',true);
 const link=path.join(project,'Alias');
 fs.symlinkSync(project,link,process.platform==='win32'?'junction':'dir');
 try{await inspect('Alias/Display',{},'INVALID_ARGUMENT')}finally{fs.unlinkSync(link)}
 check('No link traversal or script loading',!fs.existsSync(path.join(project,'.godot')));
 assert.deepEqual(snapshot(),old);
 check('Scene sources unchanged after requests',true);
 // expand() yields after parsing; the mutation is deliberately confined to this fixture.
 const race=expand(p,{path:'res://Stale.tscn'});
 fs.appendFileSync(file('Stale'),'; changed\n');
 await assert.rejects(race,e=>e.errorCode==='CONFLICT');
 check('Recheck caught concurrent edit',true);
 for(let i=0;i<=32;i++)write('Deep'+i,i===32?root:ext('Deep'+(i+1))+'\n'+root+'\n'+inst);
 await inspect('Deep0',{},'SCENE_LIMIT');
 check('Traversal stops at the declared depth',true);
 r.ok=true;
}catch(e){r.failure={stack:e.stack,code:e.errorCode,details:e.details};console.error(JSON.stringify(r.failure).slice(0,1572));process.exitCode=1}
finally{await client.close();await compact.close();r.finished=new Date().toISOString();report('hierarchy',r);console.log(r.ok,r.checks.length);removeFixture(project)}
