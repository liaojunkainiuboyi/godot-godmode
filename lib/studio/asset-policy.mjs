import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {fault,invalid} from '../config.mjs';
import {checkCancelled} from '../requests.mjs';
import {str,list,resource,projectPath,nint,separateReport} from './util.mjs';
import {inspectGLB} from './glb.mjs';
import {layoutMode,compareLayouts} from './node-layout.mjs';

const booleans=['require_uv','require_normals','require_tangents','require_morph_names','require_skin'];
const caps={max_bytes:'size',max_triangles:'triangles',max_vertices:'vertices',max_materials:'materials',max_image_size:'image_size',max_bones:'bones',min_images:'images'};
const lists=['allowed_extensions','required_extensions','required_morphs','required_animations','required_bones'];
export function rules(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input))invalid('Use a budget object');
 for(const [key,value] of Object.entries(input)){
  if(booleans.includes(key)){if(typeof value!=='boolean')invalid('Expected boolean '+key)}
  else if(Object.hasOwn(caps,key))nint(value,0,Number.MAX_SAFE_INTEGER);
  else if(lists.includes(key)){
   if(!Array.isArray(value)||value.length>512||value.some(v=>typeof v!=='string'||!v.trim()||v.length>512))invalid('Provide an array of names for '+key);
  }else invalid('Unknown GLB budget key '+key);
 }
 return input;
}
export function missing(wants,have){
 const remaining=new Map();
 for(const key of have)remaining.set(key,(remaining.get(key)??0)+1);
 return wants.filter(key=>{
  const n=remaining.get(key)||0;
  if(n)remaining.set(key,n-1);
  return !n;
 });
}
const morphs=g=>g.meshes.flatMap(m=>m.target_names);
const bones=g=>g.rigs.flatMap(s=>s.bones);
export function evaluate(g,budget={}){
 rules(budget);
 const max=xs=>xs.reduce((a,b)=>Math.max(a,b??0),0);
 const values={triangles:g.triangles,vertices:g.vertices,size:g.size,materials:g.materials.length,images:g.embedded_images,
  image_size:max(g.images.flatMap(i=>[i.width,i.height])),bones:max(g.rigs.map(r=>r.count))};
 const issues=[];
 for(const [option,key] of Object.entries(caps)){
  if(!Object.hasOwn(budget,option))continue;
  const val=values[key],limit=budget[option];
  if(option.startsWith('min_')?val<limit:val>limit)issues.push({rule:option,actual:val,limit});
 }
 if('max_image_size'in budget&&g.images.some(x=>!x.width||!x.height))issues.push({rule:'max_image_size',reason:'Unknown image dimensions'});
 for(const [key,tag] of [['require_uv','uv'],['require_normals','normal'],['require_tangents','tangent'],['require_morph_names','names_complete']]){
  if(!budget[key])continue;
  const failed=g.meshes.filter(m=>!m[tag]).map(m=>m.name);
  if(failed.length)issues.push({rule:key,meshes:failed});
 }
 if(budget.require_skin&&(!g.skins||!g.meshes.some(m=>m.skinned)))issues.push({rule:'require_skin'});
 if(budget.allowed_extensions){
  const unapproved=[...new Set([...g.extensionsUsed,...g.extensionsRequired])].filter(x=>!budget.allowed_extensions.includes(x));
  if(unapproved.length)issues.push({rule:'allowed_extensions',unapproved});
 }
 for(const [key,current] of [['required_extensions',g.extensionsUsed],['required_morphs',morphs(g)],['required_bones',bones(g)],['required_animations',g.animations]]){
  const absent=missing(budget[key]??[],current);
  if(absent.length)issues.push({rule:key,missing:absent});
 }
 return {passed:issues.length===0,values,issues};
}
export function enforce(g,budget){
 const check=evaluate(g,budget);
 if(!check.passed)throw fault('ASSET_BUDGET','Exported GLB does not satisfy the requested budget. Nothing has been placed.',{file:g.file,sha256:g.sha256,...check});
 return check;
}
// A mesh may mix primitives with and without tangents, UVs or skinning.
// Compare the affected surface area in triangle counts, not raw vertex counts:
// a lossless export is allowed to split vertices or merge material primitives.
export const wantsTangents=g=>g.meshes.some(m=>m.attributes.some(a=>a.includes('TANGENT')));
function coverage(g){
 const totals=new Map();
 const ids=new Map();
 const byMesh=new Map();
 for(const m of g.meshes){
  const key=JSON.stringify([m.name,ids.get(m.name)||0]);
  ids.set(m.name,(ids.get(m.name)||0)+1);
  const local=new Map();byMesh.set(key,local);
  for(const [i,attributes] of m.attributes.entries()){
   const n=m.primitives?.[i]?.triangles??1;
   for(const attr of attributes){
    if(!/^(?:TANGENT|NORMAL|(?:TEXCOORD|COLOR|JOINTS|WEIGHTS)_\d+)$/.test(attr))continue;
    for(const table of [local,totals]){
     const row=table.get(attr)??{primitives:0,triangles:0};
     row.primitives++;row.triangles+=n;table.set(attr,row);
    }
   }
  }
 }
 return {totals,byMesh};
}
export function coverageDelta(a,b){
 const left=coverage(a),right=coverage(b),changed=[],lost=[];
 const empty={primitives:0,triangles:0};
 for(const attribute of new Set([...left.totals.keys(),...right.totals.keys()])){
  const before=left.totals.get(attribute)??empty,after=right.totals.get(attribute)??empty;
  const affected=[];
  for(const [k,m] of left.byMesh){
   if(!right.byMesh.has(k))continue;
   const x=m.get(attribute)??empty,y=right.byMesh.get(k).get(attribute)??empty;
   if(x.triangles>y.triangles||x.primitives&&!y.primitives){
    const [mesh,instance]=JSON.parse(k); affected.push({mesh,instance,before:x,after:y});
   }
  }
  const delta={attribute,before,after,...(affected.length?{affected}:{})};
  if(before.triangles>after.triangles||before.primitives&&!after.primitives||affected.length)lost.push(delta);
  if(!isDeepStrictEqual(before,after)||affected.length)changed.push(delta);
 }
 return {changed,lost};
}
export function tangentSigns(g){
 const total={positive:0,negative:0,other:0,unmeasured:0};
 for(const mesh of g.meshes){
  for(const [i,attrs] of mesh.attributes.entries()){
   if(!attrs.includes('TANGENT'))continue;
   const signs=mesh.primitives?.[i]?.tangent_signs;
   if(!signs){total.unmeasured++;continue}
   for(const key of ['positive','negative','other'])total[key]+=signs[key];
  }
 }
 return total;
}
export function compareGLB(a,b,mode){
 const losses=[],changes=[];
 const missingNames=(key,x,y)=>{
  const lost=missing(x,y),added=missing(y,x);
  if(lost.length)losses.push({field:key,lost});
  if(lost.length||added.length)changes.push({field:key,lost,added});
 };
 missingNames('morphs',morphs(a),morphs(b));
 missingNames('bones',bones(a),bones(b));
 missingNames('animations',a.animations,b.animations);
 missingNames('extensions',a.extensionsUsed,b.extensionsUsed);
 const counts=g=>({meshes:g.meshes.length,triangles:g.triangles,vertices:g.vertices,images:g.embedded_images,skins:g.skins,materials:g.materials.length,lights:g.lights,cameras:g.cameras,
  targets:g.meshes.reduce((v,m)=>v+m.morphs,0),channels:g.motions.reduce((v,m)=>v+m.channels,0),skinned:g.meshes.filter(m=>m.skinned).length,
  with_uv:g.meshes.filter(m=>m.uv).length,with_normals:g.meshes.filter(m=>m.normal).length,with_tangents:g.meshes.filter(m=>m.tangent).length});
 const before=counts(a),after=counts(b);
 for(const key of Object.keys(before)){
  if(before[key]===after[key])continue;
  const entry={field:key,before:before[key],after:after[key]};
  changes.push(entry);
  if(before[key]>after[key]&&key!=='vertices')losses.push(entry);
 }
 const originalSigns=tangentSigns(a),newSigns=tangentSigns(b);
 if(!isDeepStrictEqual(originalSigns,newSigns))changes.push({field:'tangent_signs',before:originalSigns,after:newSigns});
 const surface=coverageDelta(a,b);
 if(surface.changed.length)changes.push({field:'primitive_attributes',attributes:surface.changed});
 if(surface.lost.length)losses.push({field:'primitive_attributes',attributes:surface.lost});
 const keys=g=>g.meshes.flatMap(m=>m.target_names.map(t=>m.name+'/'+t));
 const perMesh=missing(keys(a),keys(b));
 if(perMesh.length)changes.push({field:'mesh_morph_bindings',moved_or_missing:perMesh});
 const imageDiff=missing(a.images.map(i=>i.sha256),b.images.map(i=>i.sha256));
 if(imageDiff.length)changes.push({field:'image_payloads',reencoded_or_removed:imageDiff.length});
 const materialChanges=[];
 for(let i=0;i<Math.max(a.materials.length,b.materials.length);i++){
  const x=a.materials[i],y=b.materials[i];
  if(!isDeepStrictEqual(x,y))materialChanges.push({slot:i,before:x,after:y});
 }
 if(materialChanges.length)changes.push({field:'pbr_slots',count:materialChanges.length});
 const declarationDelta=missing(a.materials.map(m=>m.declaration_digest),b.materials.map(m=>m.declaration_digest));
 if(declarationDelta.length)changes.push({field:'material_declarations',changed_or_removed:declarationDelta.length});
 const materialDelta=missing(a.materials.map(m=>m.pbr_digest),b.materials.map(m=>m.pbr_digest));
 if(materialDelta.length)changes.push({field:'pbr_content',changed_or_removed:materialDelta.length});
 const hierarchy=mode?compareLayouts(a.hierarchy,b.hierarchy,mode):undefined;
 if(hierarchy){
  for(const field of hierarchy.fields)changes.push({field});
  for(const field of hierarchy.failed)losses.push({field,policy:mode});
 }
 return {...(mode?{hierarchy}:{}),identical:a.sha256===b.sha256,baseline:a.sha256,candidate:b.sha256,passed:!losses.length,before,after,losses,changes,material_changes:materialChanges,
  scope:'Structural loss checks and PBR slot changes. pbr_content matches float32 parameters and image payloads, ignoring sampler declarations and slot order. material_declarations also includes sampler settings and raw numeric precision. tangent_signs counts triangle-corner handedness, not exact vertex correspondence. Visual and pose parity require engine tests.'};
}
const locate=(p,f)=>{
 const file=str(f,'GLB path');
 if(path.isAbsolute(file)){
  if(!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())invalid('Expected a regular file');
  return file;
 }
 return projectPath(p,file);
};
export function run({op,o,p}){
 if(op==='compare'){
  if(Object.keys(o).some(k=>!['reference','file','budget','hierarchy'].includes(k)))invalid('Choose reference, file and optional budget or hierarchy');
  const mode=layoutMode(o.hierarchy);
  const a=inspectGLB(locate(p,o.reference),true,mode),b=inspectGLB(locate(p,o.file),true,mode);
  separateReport(p.report_path,a.file,b.file);
  const diff=compareGLB(a,b,mode),check=evaluate(b,o.budget);
  return {...diff,budget:check,passed:diff.passed&&check.passed,full_report:{diff,budget:check,reference:a,candidate:b}};
 }
 if(Object.keys(o).some(k=>!['files','folder','budget','limit'].includes(k))||Number('files'in o)+Number('folder'in o)!==1)invalid('Choose files or a project folder, plus optional budget and limit');
 const budget=rules(o.budget),limit=nint(o.limit??30,1,500);
 let files=o.files;
 if(o.folder!==undefined){
  const root=o.folder==='res://'?p.project_path:projectPath(p,o.folder);
  if(!fs.statSync(root,{throwIfNoEntry:false})?.isDirectory())invalid('Choose a project folder');
  files=list(root,{project:true}).filter(f=>/\.glb$/i.test(f)).map(f=>resource(p,f));
 }
 if(!Array.isArray(files)||files.length<1||files.length>2000)invalid('Select 1..2000 GLBs');
 const tasks=files.map(f=>locate(p,f));
 separateReport(p.report_path,...tasks);
 if(new Set(tasks.map(f=>process.platform==='win32'?f.toLowerCase():f)).size!==tasks.length)invalid('Duplicate GLB path');
 const totals={files:tasks.length,valid:0,passed:0,bytes:0,meshes:0,vertices:0,triangles:0,morphs:0,embedded_images:0,materials:0,skins:0,animations:0};
 const records=[],extensions=new Set(),textures=new Set(),examples=[];
 for(const [index,file] of tasks.entries()){
  checkCancelled();
  try{
   const g=inspectGLB(file),check=evaluate(g,budget);
   records.push({path:files[index],check,glb:g});
   totals.valid++;totals.passed+=Number(check.passed);
   totals.bytes+=g.size;totals.meshes+=g.meshes.length;totals.vertices+=g.vertices;totals.triangles+=g.triangles;
   totals.embedded_images+=g.embedded_images;totals.materials+=g.materials.length;totals.skins+=g.skins;totals.animations+=g.animations.length;
   totals.morphs+=g.meshes.reduce((n,m)=>n+m.morphs,0);
   for(const x of g.extensionsUsed)extensions.add(x);
   for(const x of g.images)if(x.sha256)textures.add(x.sha256);
   examples.push({path:files[index],sha256:g.sha256,passed:check.passed,issues:check.issues,meshes:g.meshes.length,triangles:g.triangles,images:g.embedded_images,skins:g.skins,animations:g.animations.length});
  }catch(e){
   const row={path:files[index],passed:false,error:e.errorCode||'INVALID_GLB',message:e.message};
   records.push(row);examples.push(row);
  }
 }
 examples.sort((a,b)=>Number(a.passed)-Number(b.passed)||(b.triangles||0)-(a.triangles||0));
 const summary={passed:totals.passed===totals.files,totals,extensions:[...extensions].sort(),distinct_images:textures.size,budget,
  scope:'Per-file resources, excluding scene instance duplication. Counts refer to exported primitive vertices and triangle primitives.'};
 return {...summary,items:examples.slice(0,limit),truncated:examples.length>limit,full_report:{...summary,records}};
}
