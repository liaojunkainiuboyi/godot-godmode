// Opt-in, no-edit round trip. The source is never replaced. Every output
// is written once in a new directory; an unverified file cannot be promoted.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {fault,invalid,local} from '../config.mjs';
import {checkCancelled} from '../requests.mjs';
import {exec,receipt,sha,unique,nint,str,name,separateReport} from './util.mjs';
import {destination} from './review.mjs';
import {inspectGLB} from './glb.mjs';
import {compareGLB,rules} from './asset-policy.mjs';
import {run as compare} from './batch-compare.mjs';

const worker=path.join(import.meta.dirname,'interop-worker.mjs');
const lib=path.join(import.meta.dirname,'gltf-interop.mjs');
const libraryHash='3cf166d5bd3259f625cbf24ad73285b4308956dca92b370d9cc2fc33aaf26c61';
const supported=new Set(('KHR_lights_punctual KHR_materials_anisotropy KHR_materials_clearcoat KHR_materials_emissive_strength KHR_materials_ior KHR_materials_sheen KHR_materials_specular KHR_materials_transmission KHR_materials_unlit KHR_texture_transform').split(' '));
function check(o,keys){
 if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.split(' ').includes(k)))invalid('Only these options are available for a no-edit round trip: '+keys);
}
function pin(f,digest){
 const st=fs.lstatSync(f,{throwIfNoEntry:false});
 if(!st?.isFile()||st.isSymbolicLink()||st.size>64*1024**2||sha(f)!==digest)throw fault('CONFLICT','File differs from its pin, is not a regular file, or exceeds 64 MiB',{file:f});
}
function loss(message,details){throw fault('FIDELITY_LOSS',message,details)}
function read(file,expected,geometry){
 pin(file,expected);
 const g=inspectGLB(file,true,'ordered');
 if(g.sha256!==expected)throw fault('CONFLICT','Source changed during inspection');
 if(g.external.length||g.extensionsUsed.some(k=>!supported.has(k)))invalid('Only self-contained GLBs using supported PBR, light and texture transform extensions can be reconciled');
 if(g.meshes.length>1024||g.images.length>256||g.triangles>1000000)invalid('This file exceeds reconciliation limits');
 if(geometry&&(g.triangles>250000||g.skins||g.meshes.some(m=>m.morphs||m.primitives.some(p=>p.mode!==4))))
  invalid('Shading or pre-splitting requires at most 250000 triangles and no skins or morphs');
 return g;
}
function verify(a,b,mode,preflight=false){
 const diff=compareGLB(a,b,mode);
 const signature=g=>[g.triangles,g.meshes.length,g.skins,g.cameras,g.lights,
  g.materials.map(m=>m.pbr_digest).sort(),g.images.map(i=>i.sha256).sort(),g.meshes.flatMap(m=>m.target_names).sort(),
  g.extensionsUsed.toSorted(),g.extensionsRequired.filter(v=>!preflight||v!=='KHR_lights_punctual').sort(),g.animations.toSorted()];
 if(!equal(signature(a),signature(b))||!diff.hierarchy.passed||diff.losses.length)
  loss('The scene, material, image, geometry or animation inventory changed',{mode,losses:diff.losses.slice(0,16),hierarchy:diff.hierarchy});
 return diff;
}
export function settings(o){
 check(o,'port blender_pid file dir label preview blend_copy budget reconcile hierarchy');
 if(o.hierarchy!==undefined&&o.hierarchy!=='ordered')invalid('Reconciliation always uses ordered hierarchy checks');
 for(const k of ['preview','blend_copy'])if(k in o&&typeof o[k]!=='boolean')invalid('Use boolean '+k);
 if('port'in o)nint(o.port,1,65535);
 if('blender_pid'in o)nint(o.blender_pid,1,2147483647);
 if(o.budget!==undefined)rules(o.budget);
 if(!path.isAbsolute(str(o.dir,'dir')))invalid('Choose an absolute output directory');
 str(o.file,'file');
 if(o.label!==undefined)name(o.label);
 const cfg=o.reconcile;
 check(cfg,'sha256 split shading node_order image_names light_requirement');
 if(typeof cfg.sha256!=='string'||!/^[a-f0-9]{64}$/i.test(cfg.sha256))invalid('reconcile.sha256 must match the authored GLB');
 for(const k of ['shading','node_order','image_names','light_requirement'])if(k in cfg&&typeof cfg[k]!=='boolean')invalid('Use boolean '+k);
 if(!cfg.shading&&!cfg.node_order&&!cfg.image_names&&!cfg.light_requirement)invalid('Choose shading, node_order, image_names or light_requirement');
 if('split'in cfg){
  if(!cfg.shading)invalid('Reindexing after a pre-split requires shading');
  check(cfg.split,'mesh mesh_index primitive');
  if(Object.hasOwn(cfg.split,'mesh')===Object.hasOwn(cfg.split,'mesh_index'))invalid('Choose one of mesh and mesh_index');
  if('mesh_index' in cfg.split)nint(cfg.split.mesh_index,0,1023);
  else if(str(cfg.split.mesh,'mesh').length>1024)invalid('Shorten mesh');
  nint(cfg.split.primitive,0,99999);
 }
 return {...cfg,sha256:cfg.sha256.toLowerCase()};
}

// Restrict the helper to its own modules, two pinned inputs and new output
// paths. Parse the result on the parent side as well. Never load packages
// from a project's node_modules, evaluate code, or run a shell here.
export async function transform(source,original,file,expected,folder,actions){
 checkCancelled();
 const stage=actions.split?'before-blender':'after-blender';
 const out=path.join(folder,stage+'.glb'),report=path.join(folder,stage+'.json');
 pin(source,original);pin(file,expected);pin(lib,libraryHash);
 const permit=[...new Set([lib,worker,source,file])];
 if([...permit,out,report].some(s=>s.includes('*')||s.includes(',')))invalid('Choose paths without wildcards or commas');
 if(fs.existsSync(out)||fs.existsSync(report))throw fault('CONFLICT','Reconciliation staging files already exist');
 const args=['--permission','--disable-proto=throw','--disallow-code-generation-from-strings','--max-old-space-size=512',
  ...permit.map(f=>'--allow-fs-read='+f),'--allow-fs-write='+out,'--allow-fs-write='+report,worker];
 const env=Object.fromEntries(['SystemRoot','WINDIR','LANG','LC_ALL','TZ'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 const input=JSON.stringify({...actions,source,original,file,pin:expected,out,receipt:report});
 const result=await exec(process.execPath,args,{cwd:folder,env,input,limit:4096,timeout:120000});
 pin(source,original);pin(file,expected);
 if(result.exit!==0)loss('The glTF Transform operation was refused',{stage,reason:result.log.slice(-720),signal:result.reason});
 const t=JSON.parse(fs.readFileSync(report,'utf8'));
 if(!t.ok||t.source!==source||t.original!==original||t.pin!==expected||t.file!==file||t.output!==(t.changed?out:file)||
  !Array.isArray(t.operations)||!t.operations.length)loss('Inconsistent transformation receipt',{stage});
 pin(t.output,t.sha256);
 return {file:t.output,sha256:t.sha256,receipt:report,receipt_sha256:sha(report),changed:t.changed,
  operations:t.operations.map(q=>({name:q.name,changed:q.changed,moved:q.moved??q.changes?.reduce((a,b)=>a+b.moved,0),updated:q.updated,primitives:q.matches?.length}))};
}

export async function reconcile(ctx,exchange){
 const {p,o}=ctx,cfg=settings(o);
 const source=local(p,o.file),id=cfg.sha256;
 separateReport(p.report_path,source);
 const original=read(source,id,cfg.shading);
 const {shading=false,image_names=false,node_order=false,light_requirement=false}=cfg;
 const folder=unique(destination(ctx),'glb-reconcile');
 const file=path.join(folder,'verification.json');
 const r={state:'prepared',started:new Date().toISOString(),source,source_sha256:id,folder,
  receipt:file,library_sha256:libraryHash,reconcile:cfg};
 const save=()=>receipt(file,r);
 save();
 try{
  let input=source,expected=id;
  if(cfg.split){
   r.preparation=await transform(source,id,source,id,folder,{split:cfg.split});
   input=r.preparation.file;expected=r.preparation.sha256;
   verify(original,read(input,expected,true),'ordered');
  }
  pin(source,id);pin(input,expected);
  const mode=node_order?'paths':'ordered';
  r.state='exchanging';save();
  const raw=await exchange(p,{file:input,dir:folder,port:o.port,blender_pid:o.blender_pid,label:o.label,
    blend_copy:o.blend_copy??false,preview:o.preview??false,hierarchy:mode});
  r.job_id=raw.job_id;r.transfer=raw.transfer;
  r.blender={receipt:raw.receipt,file:raw.glb.file,sha256:raw.glb.sha256,checkpoint:raw.checkpoint,gui:raw.scene.gui,
   blend:raw.scene.blend,source:raw.source_sha256,validated:raw.mcp_validated,port:raw.port,pid:raw.pid};
  r.state='checking_export';save();
  if(!raw.mcp_validated||!raw.scene.gui||raw.state!=='verified'||raw.transfer!=='blender_export'||raw.source_sha256!==expected)
   loss('An independent Blender GUI export is required');
  pin(input,expected);pin(source,id);
  const exported=read(raw.glb.file,raw.glb.sha256,shading);
  verify(original,exported,mode,light_requirement);
  r.adjusted=await transform(source,id,raw.glb.file,raw.glb.sha256,folder,{shading,node_order,image_names,light_requirement});
  const {file:candidate,sha256}=r.adjusted;
  const output=read(candidate,sha256,shading);
  verify(original,output,'ordered');
  if(image_names&&!equal(original.images,output.images))loss('Expected original image metadata and byte order');
  r.state='engine_checks';save();
  const pair={name:'Checked',reference:source,file:candidate,reference_sha256:id,sha256};
  const batch=await compare({...ctx,op:'compare',o:{dir:folder,pairs:[pair],hierarchy:'ordered',limit:1,
   budget:o.budget,appearance_checks:['gl_compatibility','forward_plus'].map(renderer=>({size_px:384,renderer,tolerance:12,max_diff_ratio:.01})),
   pose_check:{samples:33,strict_paths:true}}});
  r.verification={passed:batch.passed,complete:batch.complete,report:batch.report,sha256:batch.report_sha256,totals:batch.totals};
  pin(batch.report,batch.report_sha256);
  if(!batch.complete||!batch.passed||batch.totals.views!==6||batch.totals.blank||batch.totals.pose_runs!==original.animations.length)
   loss('Final Godot comparison failed',r.verification);
  checkCancelled();pin(source,id);pin(input,expected);pin(raw.glb.file,raw.glb.sha256);pin(candidate,sha256);
  r.source_unchanged=true;r.state='verified';r.finished=new Date().toISOString();
  r.output={file:candidate,sha256,triangles:output.triangles,vertices:output.vertices,meshes:output.meshes.length,
   images:output.images.length,extensionsUsed:output.extensionsUsed,extensionsRequired:output.extensionsRequired,
   animations:output.animations,morphs:output.meshes.flatMap(m=>m.target_names)};
  save();
  return {...r,passed:true,scope:'Only this pinned, no-edit Blender round trip. Source retained. The checked output is staged for review. The raw Blender file is recorded separately.'};
 }catch(e){
  r.rejected_at=r.state;r.state='rejected';r.finished=new Date().toISOString();r.reason={code:e.errorCode??'GLB_RECONCILE',message:e.message,details:e.details};save();
  throw fault(r.reason.code,e.message,{receipt:file,stage:r.rejected_at,reason:e.details});
 }
}
