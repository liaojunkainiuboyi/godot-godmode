// Adapter unit tests use Godot-generated calibration assets only. The
// Blender acceptance test is separate and requires an actual GUI session.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Client,fixture,removeFixture,report,out} from './testkit.mjs';
import {generator} from './calibration.mjs';
import {godot} from '../lib/config.mjs';
import {exec,sha,unique} from '../lib/studio/util.mjs';
import {importEnv} from '../lib/import-env.mjs';
import {NodeIO,ALL_EXTENSIONS} from '../lib/studio/gltf-interop.mjs';
import {transform} from '../lib/studio/reconcile.mjs';
import {inspectGLB} from '../lib/studio/glb.mjs';
const state={ok:false,started:new Date().toISOString(),checks:[]};
function check(name,ok=true){assert(ok,name);state.checks.push(name)}
const project=fixture('extends Node\n'),dir=unique(out,'glb-transform');
const c=new Client(project,{GP_PROFILE:'full',GP_DISCOVERY:'full',GP_TOOLSETS:''});
const script=path.join(project,'calibration.gd');
const program=generator.replace('var state:=GLTFState.new()','doc.root_node_mode=GLTFDocument.ROOT_NODE_MODE_KEEP_ROOT\n\t\tvar state:=GLTFState.new()').replace('obj.mesh.resource_name="Meter"',[
 'obj.mesh.resource_name="Meter"',
 'if params[0]=="long":',
 '\tobj.mesh.size=Vector3.ONE*2',
 'var lamp:=SpotLight3D.new()',
 'lamp.name="Photometry"',
 'scene.add_child(lamp)',
 'lamp.owner=scene',
 'var sibling:=Node3D.new()',
 'sibling.name="Auxiliary"',
 'scene.add_child(sibling)',
 'sibling.owner=scene'
].join('\n\t\t'));
fs.writeFileSync(script,program);
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const load=f=>io.readBinary(fs.readFileSync(f));
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const edit=async(label,fn)=>{
 const doc=await load(source);fn(doc.getRoot());
 const file=path.join(dir,label+'.glb');
 fs.writeFileSync(file,await io.writeBinary(doc),{flag:'wx'});return file;
};
const source=path.join(project,'one.glb'),different=path.join(project,'long.glb');
const status=async(fn,code)=>assert.rejects(fn,e=>e.errorCode===code);
const doPass=(ref,candidate,actions,folder=unique(dir,'check'))=>transform(ref,sha(ref),candidate,sha(candidate),folder,actions);
const scan=f=>inspectGLB(f,true,'ordered');
try{
 const exe=godot({});
 const job=await exec(exe,['--headless','--path',project,'--script',script],{cwd:project,env:importEnv(exe),timeout:30000});
 check('Godot emitted animated calibration meshes',job.exit===0&&fs.existsSync(source)&&fs.existsSync(different));
 const original=scan(source),digest=sha(source);
 check('Calibration has one light and one mesh',original.lights===1&&original.meshes.length===1);
 await c.init();
 const refuse=(patch,expected='INVALID_ARGUMENT',op='roundtrip')=>c.call('blender',{op,options:{dir,file:source,reconcile:{sha256:digest,image_names:true},...patch}},expected);
 for(const invalid of [true,null,{},[],{sha256:digest},{sha256:digest,shading:'yes'},{sha256:digest,image_names:true,other:2},
 {sha256:'short',node_order:true},{sha256:digest,node_order:true,split:{mesh:'Meter',primitive:0}},
 {sha256:digest,shading:true,split:{mesh:'Meter',mesh_index:0,primitive:0}},
 {sha256:digest,shading:true,split:{primitive:0}},{sha256:digest,shading:true,split:{mesh_index:0}},
 {sha256:digest,shading:true,split:{mesh_index:-1,primitive:0}},{sha256:digest,shading:true,split:{mesh_index:1024,primitive:0}},
 {sha256:digest,shading:true,split:{mesh_index:'0',primitive:0}},{sha256:digest,shading:true,split:{mesh_index:null,primitive:0}},
 {sha256:digest,shading:true,split:{mesh:'',primitive:0}},{sha256:digest,shading:true,split:{mesh:'Meter',primitive:-1}}])await refuse({reconcile:invalid});
 check('Invalid flag combinations rejected before any Blender session');
 for(const patch of [{edits:{}},{tangents:false},{animations:false},{preserve_source:true},{keep:true},{hierarchy:'paths'},{dir:project},{names:[]},{collection:'Scene'},{port:0}])await refuse(patch);
 check('Mutually exclusive switches and project destinations refused');
 await refuse({reconcile:{sha256:'f'.repeat(64),node_order:true}},'CONFLICT');
 check('Stale source SHA rejected before work');
 for(const op of ['send','export','receive','compare','validate','audit'])await refuse({},'INVALID_ARGUMENT',op);
 check('No reconciliation side effects in the other operations');
 const before=fs.readdirSync(dir);
 let same=await doPass(source,source,{image_names:true,node_order:true,light_requirement:true});
 check('No redundant GLB when metadata already matches',same.sha256===digest&&!same.changed&&same.file===source&&same.operations.length===3);
 check('No previous job receipt overwritten',before.every(f=>fs.existsSync(path.join(dir,f))));
 const rootOf=r=>r.listScenes()[0].listChildren()[0];
 const reversed=await edit('reversed',r=>{
  const top=rootOf(r),children=top.listChildren();assert(children.length>=2);
  for(const n of children)top.removeChild(n);
  for(const n of children.reverse())top.addChild(n);
 });
 const fixed=await doPass(source,reversed,{node_order:true});
 check('Corrected child order with all child links present',fixed.changed&&fixed.operations[0].moved>0&&json(fixed.receipt).operations[0].changes.length>0);
 assert.deepEqual(scan(fixed.file).hierarchy,original.hierarchy);
 const renamed=await edit('renamed',r=>rootOf(r).listChildren()[0].setName('Other'));
 await status(doPass(source,renamed,{node_order:true}),'FIDELITY_LOSS');check('Refused renamed siblings');
 const dup=await edit('duplicate',r=>{const c=rootOf(r).listChildren();c[1].setName(c[0].getName())});
 await status(doPass(source,dup,{node_order:true}),'FIDELITY_LOSS');check('Refused ambiguous sibling identity');
 const ext=r=>r.listExtensionsUsed().find(e=>e.extensionName==='KHR_lights_punctual');
 const flagged=await edit('flag',r=>{const k=ext(r);k.setRequired(!k.isRequired())});
 const restored=await doPass(source,flagged,{light_requirement:true});
 check('Light declaration restored only after matching photometry',restored.changed&&json(restored.receipt).operations[0].lights===1);
 assert.deepEqual(scan(restored.file).extensionsRequired,original.extensionsRequired);
 const tampered=await edit('new-energy',r=>{
  const k=ext(r);k.setRequired(!k.isRequired());
  const light=r.listNodes().map(n=>n.getExtension('KHR_lights_punctual')).find(Boolean);
  light.setIntensity(light.getIntensity()*1.5+1);
 });
 await status(doPass(source,tampered,{light_requirement:true}),'FIDELITY_LOSS');check('Refused unintended energy changes');
 const split={mesh_index:original.meshes[0].index,primitive:0};
 const named=await edit('named',r=>r.listMeshes()[0].setName('Reference'));
 const namedJob=await doPass(named,named,{split:{mesh:'Reference',primitive:0}});
 check('Unique mesh name still supported',namedJob.changed&&scan(namedJob.file).triangles===original.triangles);
 const anonymous=await edit('anonymous',r=>r.listMeshes()[0].setName(''));
 const namedByIndex=await doPass(anonymous,anonymous,{split});
 const fixture=scan(namedByIndex.file);
 check('Unnamed mesh selected by exact zero-based index',namedByIndex.changed&&fixture.vertices===fixture.triangles*3&&json(namedByIndex.receipt).operations[0].split_index===0);
 const placeholder=scan(anonymous).meshes[0].name;
 await status(doPass(anonymous,anonymous,{split:{mesh:placeholder,primitive:0}}),'FIDELITY_LOSS');
 await status(doPass(source,source,{split:{mesh_index:1,primitive:0}}),'FIDELITY_LOSS');
 check('Synthetic name and out-of-bounds index rejected');
 const prepared=await doPass(source,source,{split}),expanded=scan(prepared.file);
 check('Pre-split one selected primitive with the library',prepared.changed&&expanded.triangles===original.triangles&&expanded.vertices===expanded.triangles*3);
 const normal=await doPass(source,prepared.file,{shading:true});
 const result=scan(normal.file);
 check('Reindexed output retains animation and all triangles',result.triangles===original.triangles&&result.animations.length===original.animations.length);
 check('No tangent removal',!original.meshes[0].tangent||result.meshes[0].tangent);
 await status(doPass(source,source,{split:{mesh:'Unavailable',primitive:0}}),'FIDELITY_LOSS');
 await status(doPass(source,source,{split:{...split,primitive:80}}),'FIDELITY_LOSS');check('Unknown target mesh and primitive rejected');
 await status(doPass(source,different,{shading:true}),'FIDELITY_LOSS');check('Different triangle positions prevent shading transfer');
 const repeated=await edit('two-matches',r=>{const m=r.listMeshes()[0];m.addPrimitive(m.listPrimitives()[0].clone())});
 await status(doPass(repeated,repeated,{shading:true}),'FIDELITY_LOSS');check('Ambiguous triangle matches rejected');
 const reuse=path.dirname(normal.file),keep=sha(normal.file);
 await status(doPass(source,prepared.file,{shading:true},reuse),'CONFLICT');check('Previous output was not overwritten',sha(normal.file)===keep);
 check('Source bytes unchanged after every test',sha(source)===digest);
 state.ok=true;
}catch(e){state.failure={stack:e.stack,details:e.details,code:e.errorCode};console.error(JSON.stringify(state.failure).slice(0,1000));process.exitCode=1}
finally{await c.close();state.finished=new Date().toISOString();report('interop',state);removeFixture(project);console.log('interop',state.ok,state.checks.length)}
