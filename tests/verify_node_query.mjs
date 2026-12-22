// Real MCP clients plus narrow engine-boundary cases with a pre-recorded shape.
// End-to-end editor/runtime coverage lives in the separate live query test.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,removeFixture,report,out} from './testkit.mjs';
import {queryNodes} from '../lib/studio/node-query.mjs';
import {sha,unique} from '../lib/studio/util.mjs';
const state={ok:false,started:new Date().toISOString(),checks:[]};
function check(s,b=true){assert(b,s);state.checks.push(s)}
const project=fixture('extends Node\n'),p={project_path:project};
const scene=(file,lines)=>fs.writeFileSync(path.join(project,file+'.tscn'),'[gd_scene format=3]\n'+lines.join('\n')+'\n',{flag:'wx'});
const job=unique(out,'nodes');
scene('Leaf',[
 '[ext_resource type="Script" path="res://Leaf.gd" id="s"]',
 '[ext_resource type="PackedScene" path="res://rack.glb" id="box"]',
 '[ext_resource type="Mesh" path="res://custom.tres" id="mesh"]',
 '[node name="Proto" type="Node3D"]',
 'script = ExtResource("s")',
 '[node name="Gear" parent="." instance=ExtResource("box")]',
 '[node name="Part" type="MeshInstance3D" parent="Gear"]',
 'mesh = ExtResource("mesh")',
 '[node name="子件" type="CollisionShape3D" parent="Gear"]',
 'shape = SubResource("Capsule_A")',
 '[node name="Gear2" type="Marker3D" parent="."]',
 'metadata/text = "quoted',
 'script = ExtResource(\"s\")',
 'mesh = SubResource(\"Fake\")',
 ' "',
 '; script = ExtResource("s")',
 '[connection signal="ready" from="." to="." method="noop"]',
 'mesh = ExtResource("mesh")'
]);
scene('Outer',[
 '[ext_resource type="PackedScene" path="res://Leaf.tscn" id="e"]',
 '[ext_resource type="Script" path="res://Changed.gd" id="s2"]',
 '[node name="Outer" type="Node3D"]',
 '[node name="East" parent="." instance=ExtResource("e")]',
 'script = ExtResource("s2")',
 '[node name="Part" parent="East/Gear"]',
 'mesh = SubResource("Different")',
 '[node name="East2" parent="." instance=ExtResource("e")]',
 'script = null',
 '[node name="NotALeaf" type="Marker3D" parent="."]'
]);
const uri='res://Outer.tscn',source=path.join(project,'Outer.tscn'),old=sha(source);
const c=new Client(project,{GP_PROFILE:'full',GP_DISCOVERY:'full',GP_TOOLSETS:''});
const lookup=new Client(project,{GP_PROFILE:'read',GP_DISCOVERY:'search',GP_TOOLSETS:''});
const ask=(select,extras={},error)=>c.call('project',{op:'inspect',options:{path:uri,select,...extras}},error);
const rejected=(select,more)=>ask(select,more,'INVALID_ARGUMENT');
const set=(field,op,value)=>({field,op,value});
const key=r=>r.path,deep=assert.deepEqual;
const root='/Outer';
const label=v=>root+'/'+v,at=s=>state.all.find(r=>r.path===label(s));
try{
 await c.init();await lookup.init();
 const all=['path','name','class','depth','children','index','parent','source','line','instance','asset','asset_root','script','declared_script','declared','declarations','engine_path','mesh_resource','shape_resource'];
 const base=await ask({fields:all});
 state.all=base.rows;
 assert.match(base.snapshot,/^[a-f0-9]{64}$/);
 check('Expanded repeated leaves with distinct paths',base.role==='project'&&base.rows.length===12&&base.matched===12&&base.examined===12&&base.source.opaque===2&&base.source.missing===0);
 check('Every selected field exists, including nulls',state.all.every(r=>equalKeys(r,all)&&r.declared&&r.engine_path===null));
 check('Imported root and inherited class',at('East').class==='Node3D'&&at('East').declarations===2&&at('East').instance==='res://Leaf.tscn');
 check('Most local script binding wins including an explicit null',at('East').script==='res://Changed.gd'&&at('East2').script===null);
 check('Child override replaces an inherited mesh binding',at('East/Gear/Part').mesh_resource===uri+'::Different'&&at('East2/Gear/Part').mesh_resource==='res://custom.tres');
 check('Collision binding in a nested text scene',at('East/Gear/子件').shape_resource==='res://Leaf.tscn::Capsule_A');
 check('Ignored quoted lines, comments and non-node sections',!at('East/Gear2').script&&!at('East2/Gear2').mesh_resource);
 check('Exact path segments for the closest imported ancestor',at('East2/Gear/Part').asset==='res://rack.glb'&&at('East2/Gear/Part').asset_root==='/Outer/East2/Gear'&&at('East2/Gear2').asset===null);
 check('Parents, children, depth and row indices',base.rows[0].children===3&&base.rows[0].parent===null&&at('East/Gear/Part').depth===3&&state.all.every((r,i)=>r.index===i));
 const rule={where:[set('path','under','/Outer/East'),set('depth','gte',2)],any:[set('name','contains','PART'),set('name','starts_with','子')],fields:['name','class']};
 const selected=await ask(rule);
 deep(selected.rows,[{name:'Part',class:'MeshInstance3D'},{name:'子件',class:'CollisionShape3D'}]);check('Intersection, alternatives, mixed-case text, Unicode and a boundary-safe descendant filter');
 const common={fields:['path'],where:[set('class','in',['Marker3D',null])],order_by:[{field:'path',desc:true}],format:'array'};
 const group=await ask(common,{limit:2});
 const allpaths=base.rows.filter(x=>!x.class||x.class==='Marker3D').map(key).sort().reverse().map(v=>[v]);
 const more=await ask(common,{limit:10,offset:group.next_offset,expected_snapshot:base.snapshot});
 deep([...group.rows,...more.rows],allpaths);
 check('Paged array rows, typed membership, null and descending sort',group.truncated&&group.next_offset===2&&!more.truncated&&more.next_offset===null);
 const last=await ask({fields:['name']},{offset:999,limit:1});check('Page beyond end',!last.truncated&&last.returned===0&&last.next_offset===null);
 const agg=await ask({where:[set('asset','ne',null)],group_by:['asset','class'],order_by:[{field:'count',desc:true},{field:'class'}]});
 check('Group by tuple and sort on count, null placed last',agg.total===3&&agg.matched===6&&agg.rows.every(r=>r.count===2)&&agg.rows.at(-1).class===null);
 const count=await ask({group_by:[],where:[set('name','eq','does not exist')]});
 deep(count.rows,[{count:0}]);check('Count over no matching nodes');
 const numeric=await ask({group_by:[],where:[set('depth','lt',4),set('index','lte',11),set('depth','gt',0),set('declared','eq',true),set('asset','ends_with','.GLB')]});
 deep(numeric.rows,[{count:6}]);check('Numeric, boolean and suffix predicates');
 const report_path=path.join(job,'nodes.json');
 const saved=await c.call('project',{op:'inspect',options:{path:uri,limit:2,select:{fields:all}},report_path});
 const restored=JSON.parse(fs.readFileSync(report_path,'utf8'));
 deep(restored.rows,state.all);
 check('Full report has all rows despite a two-row reply',saved.rows.length===2&&restored.snapshot===base.snapshot&&restored.returned===12);
 const dispatch=async select=>(await lookup.request('tools/call',{name:'godot_dispatch',arguments:{route:'project.inspect',args:{project_path:project,options:{path:uri,select}}}})).structuredContent;
 const lite=await dispatch(rule);deep(lite.rows,selected.rows);check('Read-only discovery dispatch returns the same projection');
 for(const route of ['project.inspect','workshop.state','world.inspect']){
  const found=(await lookup.request('tools/call',{name:'godot_find',arguments:{query:route,schema:true}})).structuredContent;
  const spec=found.items.find(x=>x.route===route);
  const q=spec.args.properties.options.properties.select.properties;
  deep(q.fields.items.enum.toSorted(),all.toSorted());check('On-demand selector contract for '+route);
 }
 const wrong=[null,false,[],1,{fields:[]},{fields:['path','path']},{fields:['eval']},{where:[]},{group_by:[],fields:['name']},
  {order_by:[{field:'name'},{field:'name'}]},{order_by:[{field:'count'}]},{group_by:['class'],order_by:[{field:'name'}]},
  {order_by:[{field:'path',desc:4}]},{format:'sql'},{any:false},{sql:'unavailable'},JSON.parse('{"__proto__":{"p":true}}')];
 for(const r of [set('path','under','/x/'),set('path','under','relative'),set('depth','eq','4'),set('script','in',[]),set('declared','gt',true),
     set('path','contains',null),set('name','ends_with',''),set('depth','contains',2),set('children','lt',null),
     set('name','in',[false]),set('name','eq','a'.repeat(1025)),set('constructor','eq','a'),set('class','exec','func'),null])wrong.push({where:[r]});
 for(const s of wrong)await rejected(s);
 for(const more of [{expand_instances:false},{offset:-1},{offset:75001},{limit:0},{expected_snapshot:'stale'},{source_scene:uri},{root:'/root'}, {query:'text'}, {path:'res://.godot/a.tscn'},{path:'res://../b.tscn'}])await rejected({},more);
 check('Refused '+(wrong.length+10)+' malformed filters and unsafe option combinations');
 check('No side effects on text sources or prototype',sha(source)===old&&!Object.hasOwn({},'p'));
 const mock=(role,o,tree,cb)=>queryNodes({p,o,call:async(method,args)=>{
  assert.equal(method,role==='editor'?'scene.tree':'runtime.tree');
  assert.equal(args.include_transforms,false);
  await cb?.(args);return {tree};
 }},role);
 const node=(path,children=[])=>({path,name:path.split('/').at(-1),class:'Node3D',children});
 const rootPath='/root/Outer',branch=rootPath+'/East';
 const fake=node(rootPath,[node(branch,[node(branch+'/Gear'),node(branch+'/Added')])]);
 const scene={source_scene:uri,select:{fields:all}};
 const obs=await mock('runtime',scene,fake,x=>assert.equal(x.root,rootPath));
 check('Unmatched live nodes and missing declarations both reported',obs.source.unmatched===1&&obs.source.missing===9&&obs.rows.at(-1).declared===false);
 const zero=await mock('runtime',{...scene,max_depth:0},fake,x=>assert.equal(x.max_depth,1));
 check('Extra depth identifies a cut-off tree, preserving child count',zero.tree_truncated&&zero.examined===1&&zero.rows[0].children===1);
 const truncated=await mock('editor',{...scene,max_depth:1},fake);
 check('Editor truncation is not page truncation',truncated.tree_truncated&&!truncated.truncated);
 const full=await mock('editor',{...scene,max_depth:2},fake);
 check('Exact-boundary leaf is complete',!full.tree_truncated&&full.rows.at(-1).engine_path.endsWith('/Added'));
 const stale=(promise,reason)=>assert.rejects(promise,e=>e.errorCode===reason);
 await stale(mock('editor',scene,node('/root/Other')),'CONFLICT');
 await stale(mock('runtime',scene,node('/wrong/Outer')),'CONFLICT');
 await stale(mock('runtime',{...scene,expected_snapshot:zero.snapshot},fake),'CONFLICT');
 check('Root and snapshot conflicts fail closed');
 for(const root of ['/',true,'/root/../H','/root/','/root//Name','/root/A:B'])await stale(mock('runtime',{select:{},root},fake),'INVALID_ARGUMENT');
 await stale(mock('runtime',{...scene,root:rootPath},fake),'INVALID_ARGUMENT');
 await stale(mock('runtime',{...scene,max_depth:49},fake),'INVALID_ARGUMENT');
 check('Runtime root and maximum depth validation');
 await stale(mock('editor',{select:{}},node('/root/Name',[node('/root/Other')])),'ENGINE_ERROR');
 await stale(mock('editor',{select:{}},node(rootPath,[node(branch),node(branch)])),'ENGINE_ERROR');
 check('Inconsistent engine paths or duplicate siblings are rejected');
 await stale(mock('runtime',scene,fake,()=>fs.appendFileSync(source,'; changed while waiting\n')),'CONFLICT');
 await ask({}, {expected_snapshot:base.snapshot},'CONFLICT');
 check('Changed files invalidate a pending live query and a subsequent page');
 state.ok=true;
}catch(e){
 state.failure={code:e.errorCode,stack:e.stack,details:e.details};console.error(JSON.stringify(state.failure).slice(0,1000));process.exitCode=1
}finally{
 await c.close();await lookup.close();state.finished=new Date().toISOString();report('node_query',state);removeFixture(project);
 console.log('node_query',state.ok,state.checks.length)
}
function equalKeys(o,a){return Object.keys(o).join('|')===a.join('|')}
