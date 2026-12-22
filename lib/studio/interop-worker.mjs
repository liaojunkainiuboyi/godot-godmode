// Isolated adapter for the official glTF Transform graph API. Only ever
// produces a new file in the caller's private staging directory.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Document,NodeIO,ALL_EXTENSIONS,unweld,weld,weldPrimitive,unpartition,copyToDocument,mergeDocuments,createDefaultPropertyResolver} from './gltf-interop.mjs';
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const hash=x=>createHash('sha256').update(x).digest('hex');
const digest=x=>hash(JSON.stringify(x));
const acquire=(file,pin)=>{
 const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink()&&st.size<=64*1024**2,'Expected a bounded regular GLB file');
 const bytes=fs.readFileSync(file);assert.equal(hash(bytes),pin,'Pinned GLB changed');
 return bytes;
};

function observe(document){
 const root=document.getRoot();
 assert(!root.listSkins().length,'No skin may be present in a shading or split pass');
 const nodes=root.listNodes();
 const fingerprint=accessor=>{
   const a=accessor.getArray();
   return [a.constructor.name,accessor.getType(),accessor.getCount(),hash(Buffer.from(a.buffer,a.byteOffset,a.byteLength))];
 };
 const animations=root.listAnimations().map(a=>({
   name:a.getName(),channels:a.listChannels().map(c=>{
    const sampler=c.getSampler(),target=nodes.indexOf(c.getTargetNode());
    assert(target>=0&&sampler);
    return {node:target,path:c.getTargetPath(),interpolation:sampler.getInterpolation(),input:fingerprint(sampler.getInput()),output:fingerprint(sampler.getOutput())};
   })}));
 const state={animations,extensions:root.listExtensionsUsed().map(x=>x.extensionName).sort(),materials:root.listMaterials().map(t=>t.getName()),images:root.listTextures().map(t=>hash(t.getImage())).sort(),nodes:root.listNodes().map(n=>[n.getName(),n.getMatrix(),n.listChildren().map(t=>t.getName())]),meshes:[],triangles:0,vertices:0,tangents:0};
 for(const mesh of root.listMeshes()){
  const row={mesh:mesh.getName(),primitives:[]};state.meshes.push(row);
  for(const prim of mesh.listPrimitives()){
   assert(prim.getMode()===4&&prim.listTargets().length===0,'Split and shading require triangles without morph targets');
   const pos=prim.getAttribute('POSITION'),index=prim.getIndices(),count=index?index.getCount():pos.getCount();
   assert(count>0&&count%3===0&&state.triangles+count/3<=250000,'Triangle limit for expanded face attributes');
   const fields={},vertexCount=pos.getCount();
   // Read-only fingerprints of every attribute in triangle order. Storage layout may differ.
   for(const key of prim.listSemantics().sort()){
    const acc=prim.getAttribute(key);assert.equal(acc.getCount(),vertexCount);
    const fingerprint=createHash('sha256'),element=[];
    for(let i=0;i<count;i++){
     const v=index?index.getScalar(i):i;
     assert(v>=0&&v<vertexCount);acc.getElement(v,element);
     assert(element.length===acc.getElementSize()&&element.every(Number.isFinite));
     fingerprint.update(JSON.stringify(element));
    }
    fields[key]=fingerprint.digest('hex');
   }
   row.primitives.push({vertices:vertexCount,corners:count,indexed:!!index,fields,material:prim.getMaterial()?.getName(),slot:root.listMaterials().indexOf(prim.getMaterial())});
   state.triangles+=count/3;state.vertices+=vertexCount;
   if(fields.TANGENT)state.tangents+=count;
  }
 }
 return state;
}

// Copy complete authored shading accessors only after a unique triangle match,
// including primitive order, UV correspondence and sub-degree normal agreement.
// An absent tangent can never remove an exported tangent.
async function geometry(doc,original,split){
 const before=observe(doc);let preserved=null;
 if(!split){
 const prior=observe(original);
 assert.equal(prior.triangles,before.triangles);
 assert.equal(prior.meshes.length,before.meshes.length);
 assert.deepEqual(prior.images,before.images);
 await original.transform(unweld());await doc.transform(unweld());
 const records=[],picks=[],used=new Set(),epsilon=0.0000001;
 const orig=original.getRoot(),current=doc.getRoot();
 const rawPrimitives=orig.listMeshes().flatMap((m,i)=>m.listPrimitives().map((p,j)=>({p,mesh:m.getName(),fp:prior.meshes[i].primitives[j],i,j})));
 for(const [i,m] of current.listMeshes().entries()){
  for(const [j,p] of m.listPrimitives().entries()){
   const fp=before.meshes[i].primitives[j];
   const matches=rawPrimitives.filter(x=>x.fp.corners===fp.corners&&x.fp.fields.POSITION===fp.fields.POSITION);
   if(matches.length!==1)throw Error('no exact unique triangle mapping '+i+' '+j+' '+m.getName()+' '+fp.corners+' got '+matches.length);
   const srcPrim=matches[0];
   const s=srcPrim.p;
   assert(!used.has(s));used.add(s);
   assert(!s.getIndices()&&!p.getIndices());
   // Only validate values. All transformation and indexing is done by glTF Transform.
   const same=new Set([...s.listSemantics(),...p.listSemantics()]);
   for(const key of same){
    if(key.startsWith('TEXCOORD_')||['NORMAL','TANGENT'].includes(key))continue;
    assert.equal(fp.fields[key],srcPrim.fp.fields[key],key);
   }
   let uvDelta=0;
   for(const key of [...same].filter(k=>k.startsWith('TEXCOORD_'))){
    const left=s.getAttribute(key),right=p.getAttribute(key);
    assert(left&&right&&left.getCount()===right.getCount());
    assert(left.getComponentType()===right.getComponentType()&&left.getNormalized()===right.getNormalized(),'UV encoding mismatch');
    const la=left.getArray(),ra=right.getArray();
    assert.equal(la.length,ra.length);
    for(let h=0;h<la.length;h++)uvDelta=Math.max(uvDelta,Math.abs(la[h]-ra[h]));
   }
   assert(uvDelta<=epsilon);
   const l=s.getAttribute('NORMAL'),r=p.getAttribute('NORMAL');assert(l&&r&&l.getCount()===r.getCount());
   const u=[],v=[];let maxDelta=0;
   for(let h=0;h<l.getCount();h++){
    l.getElement(h,u);r.getElement(h,v);
    maxDelta=Math.max(maxDelta,Math.hypot(u[0]-v[0],u[1]-v[1],u[2]-v[2]));
   }

   assert(maxDelta<0.0063,'original normals deviate '+maxDelta+' at '+m.getName()+'/'+j);
   const attrs=['NORMAL','TANGENT'];
   const copied=[];
   for(const key of attrs){
    // Missing source tangents are never used to remove a Blender tangent.
    const a=s.getAttribute(key);if(!a)continue;
    assert.equal(a.getCount(),fp.corners);assert(p.getAttribute(key));
    copied.push(key);picks.push({p,key,a});
   }
   records.push({i,j,sourceMesh:srcPrim.i,sourcePrimitive:srcPrim.j,name:m.getName(),source:srcPrim.mesh,corners:fp.corners,copied,uvDelta,maxDelta});
  }
 }
 assert.equal(used.size,rawPrimitives.length);
 assert(picks.length);
 const mapping=copyToDocument(doc,original,[...new Set(picks.map(x=>x.a))]);
 for(const {p,key,a}of picks){
  const attribute=mapping.get(a);assert(attribute);
  p.setAttribute(key,attribute);
 }
 await doc.transform(weld(),unpartition());
 preserved={prior,records};
}

let splitIndex=null;
if(split){
 const inventory=doc.getRoot().listMeshes();
 const byName=Object.hasOwn(split,'mesh');
 assert(byName!==Object.hasOwn(split,'mesh_index'),'Choose a mesh name or an index');
 if(byName){
  const meshes=inventory.filter(m=>m.getName()&&m.getName()===split.mesh);
  assert.equal(meshes.length,1,'The split mesh name must uniquely identify a mesh');
  splitIndex=inventory.indexOf(meshes[0]);
 }else splitIndex=split.mesh_index;
 assert(Number.isInteger(splitIndex)&&splitIndex>=0&&splitIndex<inventory.length,'Unknown mesh index');
 const chosen=inventory[splitIndex];
 assert(Number.isInteger(split.primitive)&&split.primitive>=0&&chosen.listPrimitives()[split.primitive],'Unknown primitive index');
 await doc.transform(unweld());
 for(const m of doc.getRoot().listMeshes())for(const [index,p]of m.listPrimitives().entries()){
  if(m!==chosen||index!==split.primitive)weldPrimitive(p);
 }
}
const out=await io.writeBinary(doc),after=observe(await io.readBinary(out));
for(const k of ['triangles','materials','images','extensions','nodes','animations'])assert.deepEqual(after[k],before[k],k);
assert.equal(after.meshes.length,before.meshes.length);
assert(after.tangents>=before.tangents);
for(const [i,m]of before.meshes.entries()){
 const other=after.meshes[i];
 assert(other.mesh===m.mesh&&other.primitives.length===m.primitives.length);
 for(const [j,p]of m.primitives.entries()){
  const q=other.primitives[j];
  assert(q.corners===p.corners&&q.material===p.material&&q.slot===p.slot);
  for(const [k,v]of Object.entries(p.fields)){
   assert(q.fields[k]);
   const rec=preserved?.records.find(t=>t.i===i&&t.j===j);
   if(rec?.copied.includes(k)){
    const original=preserved.prior.meshes[rec.sourceMesh].primitives[rec.sourcePrimitive];
    assert.equal(q.fields[k],original.fields[k],k);
   }else assert.equal(q.fields[k],v,k);
  }
  assert.deepEqual(Object.keys(p.fields),Object.keys(q.fields));
  if(split&&i===splitIndex&&j===split.primitive)assert(!q.indexed&&q.vertices===q.corners);
 }
}
assert(!after.extensions.includes('KHR_animation_pointer'));

 return {out,proof:{triangles:after.triangles,vertices_before:before.vertices,vertices:after.vertices,
   tangent_corners:after.tangents,mesh_count:after.meshes.length,attributes_sha256:digest(after.meshes),
   split:split??null,split_index:splitIndex,matches:preserved?.records}};
}
const names=list=>list.map(n=>n.getName());
function inputs(d,ignoreOrder=false){
 const r=d.getRoot();
 const fp=a=>a?[a.getType(),a.getNormalized(),a.getCount(),a.getComponentType(),hash(Buffer.from(a.getArray().buffer,a.getArray().byteOffset,a.getArray().byteLength))]:null;
 const meshes=r.listMeshes(),nodes=r.listNodes(),acc=r.listAccessors();
 const childNames=x=>ignoreOrder?names(x.listChildren()).sort():names(x.listChildren());
 return {
  collections:[r.listScenes(),meshes,r.listMaterials(),nodes,r.listAnimations(),r.listSkins(),r.listCameras()].map(names),
  extensions:r.listExtensionsUsed().map(e=>e.extensionName).sort(),
  images:r.listTextures().map(t=>hash(t.getImage())).sort(),links:nodes.map(n=>[n.getMatrix(),n.getWeights(),meshes.indexOf(n.getMesh()),childNames(n)]),
  attributes:acc.map(a=>JSON.stringify(fp(a))).sort(),
  scenes:r.listScenes().map(n=>childNames(n)),
  morphs:meshes.map(m=>m.listPrimitives().map(p=>p.listTargets().map(t=>t.listSemantics().sort().map(k=>[k,fp(t.getAttribute(k))])))),
  rigs:r.listSkins().map(s=>[s.listJoints().map(j=>nodes.indexOf(j)),nodes.indexOf(s.getSkeleton()),fp(s.getInverseBindMatrices())]),
  channels:r.listAnimations().map(a=>a.listChannels().map(c=>[nodes.indexOf(c.getTargetNode()),c.getTargetPath(),c.getSampler().getInterpolation(),fp(c.getSampler().getInput()),fp(c.getSampler().getOutput())])),
  prim:meshes.map(m=>m.listPrimitives().map(p=>[p.getMode(),r.listMaterials().indexOf(p.getMaterial()),fp(p.getIndices()),p.listSemantics().sort().map(k=>[k,fp(p.getAttribute(k))])]))
 };
}
const textureID=t=>[hash(t.getImage()),t.getMimeType()].join('/');
const descriptors=d=>d.getRoot().listTextures().map(t=>({name:t.getName(),image:textureID(t)}));
function unique(items){
 const a=names(items);assert(a.every(Boolean)&&a.length===new Set(a).size,'empty/ambiguous node name');return a;
}
async function siblings(ref,doc){
const before=inputs(doc,true),changes=[];
const id=n=>n.getName();
function visit(r,c,parents,apply){
 assert(parents.length<=256,'Tree exceeds the bounded depth');
 const a=r.listChildren(),b=c.listChildren();
 const target=unique(a),actual=unique(b);
 assert.deepEqual(actual.toSorted(),target.toSorted(),JSON.stringify(parents));
 const candidates=new Map(b.map(n=>[id(n),n]));
 const moved=actual.filter((v,i)=>target[i]!==v).length;
 if(moved){
  if(!apply)throw Error('order mismatch on independent reload');
  changes.push({parent:parents,moved,before:actual,after:target});
  for(const node of b)c.removeChild(node);
  for(const key of target)c.addChild(candidates.get(key));
  assert.deepEqual(names(c.listChildren()),target);
 }
 for(const node of a)visit(node,candidates.get(id(node)),parents.concat([id(node)]),apply);
}
const compare=(r,d,apply)=>{
 const src=r.getRoot().listScenes(),dst=d.getRoot().listScenes();
 assert.equal(src.length,dst.length);assert(src.length>0);
 for(const [i,s] of src.entries())visit(s,dst[i],[i],apply);
};

compare(ref,doc,true);
if(!changes.length)return {proof:{changes}};
const out=await io.writeBinary(doc),reload=await io.readBinary(out);
compare(ref,reload,false);
assert.equal(digest(before),digest(inputs(reload,true)),'Payload changed while restoring child order');
return {out,proof:{changes,attributes:before.attributes.length,retained:digest(before)}};
}
async function textures(ref,doc){
 const expected=descriptors(ref),prior=descriptors(doc);
 if(digest(expected)===digest(prior))return {proof:{updated:0,moved:0}};
 const before=inputs(doc);assert.equal(expected.length,prior.length);
 const keys=expected.map(q=>q.image),pool=new Set();
 assert.deepEqual(keys.toSorted(),prior.map(x=>x.image).sort());
 for(const k of keys)assert.equal(new Set(expected.filter(q=>q.image===k).map(q=>q.name)).size,1);
 const order=keys.map(k=>{
  const tex=doc.getRoot().listTextures().find(t=>textureID(t)===k&&!pool.has(t));
  assert(tex);pool.add(tex);return tex;
 });
 const adjusted=new Document();
 const resolve=createDefaultPropertyResolver(adjusted,doc);
 for(const texture of order)resolve(texture);
 mergeDocuments(adjusted,doc,resolve);adjusted.getRoot().copy(doc.getRoot(),resolve);
 for(const [n,t]of order.entries())resolve(t).setName(expected[n].name);
 assert.deepEqual(descriptors(adjusted),expected,'graph order');
 const buffer=await io.writeBinary(adjusted);
 const reload=await io.readBinary(buffer);
 assert.deepEqual(descriptors(reload),expected,'image order');
 const after=inputs(reload);
 for(const k of Object.keys(before))assert.equal(digest(after[k]),digest(before[k]),k);

 return {out:buffer,proof:{retained:digest(before),images:order.length,
  updated:order.filter((t,i)=>t.getName()!==expected[i].name).length,
  moved:expected.filter((t,i)=>t.image!==prior[i].image).length}};
}

function photometry(d){
 return d.getRoot().listNodes().flatMap(n=>{
  const l=n.getExtension('KHR_lights_punctual');
  if(!l)return [];
  return [{node:n.getName(),name:l.getName(),type:l.getType(),intensity:l.getIntensity(),color:l.getColor(),range:l.getRange(),
   inner:l.getInnerConeAngle(),outer:l.getOuterConeAngle(),matrix:n.getWorldMatrix()}];
 }).sort((a,b)=>a.node<b.node?-1:a.node>b.node?1:0);
}
async function lights(ref,doc){
 const key='KHR_lights_punctual',required=d=>d.getRoot().listExtensionsRequired().map(x=>x.extensionName).sort();
 const expected=required(ref),prior=required(doc);
 if(digest(expected)===digest(prior))return {proof:{expected,prior}};
 assert.deepEqual(expected.filter(v=>v!==key),prior.filter(v=>v!==key),'Another extension requirement differs');
 const a=photometry(ref),b=photometry(doc);
 assert(a.length&&a.length===b.length&&a.every(x=>x.node)&&new Set(a.map(x=>x.node)).size===a.length,'Ambiguous light nodes');
 let delta=0;
 for(const [i,left]of a.entries()){
  const {matrix:m,...x}=left,{matrix:n,...y}=b[i];
  assert.deepEqual(x,y,'Light data changed');
  assert.equal(m.length,16);assert.equal(n.length,16);
  delta=Math.max(delta,...m.map((t,j)=>Math.abs(t-n[j])));
 }
 assert(delta<=1e-6,'Light transforms changed');
 const before=inputs(doc);
 const ext=doc.getRoot().listExtensionsUsed().find(x=>x.extensionName===key);
 assert(ext,'Lights extension unavailable');
 ext.setRequired(expected.includes(key));
 const out=await io.writeBinary(doc),check=await io.readBinary(out);
 assert.deepEqual(required(check),expected);
 assert.equal(digest(photometry(check)),digest(b),'Light data changed during round trip');
 assert.equal(digest(before),digest(inputs(check)),'Resource loss while aligning light requirements');
 return {out,proof:{prior,expected,lights:b.length,max_matrix_delta:delta,unchanged:digest(b),retained:digest(before)}};
}

async function run(q){
 const {source,original,file,pin,out,receipt,split,shading,node_order,image_names,light_requirement}=q;
 const ref=acquire(source,original);
 let bytes=acquire(file,pin);
 const report={ok:false,source,original,file,pin,library:'glTF Transform 4.5.1',operations:[]};
 const apply=async(name,fn)=>{
  const doc=await io.readBinary(bytes);
  const before=hash(bytes);
  const {out,proof}=await fn(doc);
  if(out){assert(out.length<=64*1024**2,'Output file is too large');bytes=out}
  const after=hash(bytes);
  report.operations.push({name,before,after,changed:after!==before,...proof});
 };
 if(split){
  assert.equal(pin,original);
  await apply('split',doc=>geometry(doc,null,split));
 }else{
  if(shading)await apply('shading',async doc=>geometry(doc,await io.readBinary(ref),null));
  if(node_order)await apply('node_order',async doc=>siblings(await io.readBinary(ref),doc));
  if(image_names)await apply('image_names',async doc=>textures(await io.readBinary(ref),doc));
  if(light_requirement)await apply('light_requirement',async doc=>lights(await io.readBinary(ref),doc));
 }
 assert(report.operations.length);
 acquire(source,original);acquire(file,pin);
 const sha256=hash(bytes);
 const changed=pin!==sha256;
 if(changed)fs.writeFileSync(out,bytes,{flag:'wx'});
 Object.assign(report,{ok:true,sha256,changed,output:changed?out:file});
 fs.writeFileSync(receipt,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
}
try{await run(JSON.parse(fs.readFileSync(0,'utf8')))}
catch(error){console.error(String(error.message).slice(0,580));process.exitCode=1}
