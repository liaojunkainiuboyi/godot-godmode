import fs from 'node:fs';
import {invalid,fault} from '../config.mjs';
import {sha,exists,hash} from './util.mjs';
import {layout} from './node-layout.mjs';
const int=n=>Number.isSafeInteger(n)&&n>=0;
function dimensions(b){
 const u=(off)=>b.readUInt32BE(off);
 if(b.length>=24&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return {format:'png',width:u(16),height:u(20)};
 if(b.length>=28&&b.subarray(0,12).toString('hex')==='ab4b5458203230bb0d0a1a0a')return {format:'ktx2',width:b.readUInt32LE(20),height:b.readUInt32LE(24)};
 if(b.length>=30&&b.toString('ascii',8,12)==='WEBP'){
  const tag=b.toString('ascii',12,16);
  if(tag==='VP8X')return {format:'webp',width:b.readUIntLE(24,3)+1,height:b.readUIntLE(27,3)+1};
  if(tag==='VP8L')return {format:'webp',width:(b.readUInt32LE(21)&16383)+1,height:((b.readUInt32LE(21)>>>14)&16383)+1};
  if(tag==='VP8 ')return {format:'webp',width:b.readUInt16LE(26)&16383,height:b.readUInt16LE(28)&16383};
 }
 if(b.length>=4&&b.readUInt16BE(0)===0xffd8){
  for(let i=2;i+9<b.length;){
   if(b[i++]!==255)break;
   while(b[i]===255)i++;
   if(i+8>b.length)break;
   const tag=b[i++],n=b.readUInt16BE(i);
   if(tag===0xda||n<2)break;
   if(tag>=0xc0&&tag<=0xcf&&![0xc4,0xc8,0xcc].includes(tag))return {format:'jpeg',width:b.readUInt16BE(i+5),height:b.readUInt16BE(i+3)};
   i+=n;
  }
 }
 return {format:'unknown',width:null,height:null};
}
function component(a){
 const bytes=({5120:1,5121:1,5122:2,5123:2,5125:4,5126:4})[a.componentType];
 const columns=({MAT2:2,MAT3:3,MAT4:4})[a.type]??1;
 const column=bytes*({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:2,MAT3:3,MAT4:4})[a.type];
 const padded=columns===1?column:Math.ceil(column/4)*4;
 return {width:padded*columns,needed:(columns-1)*padded+column,bytes};
}
// Read only. Preserve bytes, tangents, skin data and all body buffers exactly.
export function inspectGLB(file,strict=true,hierarchy=false){
 if(!exists(file)||!file.toLowerCase().endsWith('.glb'))invalid('Expected an existing .glb');
 const size=fs.statSync(file).size;
 function ensure(ok,reason){if(!ok)throw fault('INVALID_GLB',reason)}
 const fd=fs.openSync(file,'r');
 const read=(pos,n)=>{ensure(int(pos)&&int(n)&&pos+n<=size&&n<=512*1024*1024,'Invalid GLB data span');const b=Buffer.alloc(n);ensure(fs.readSync(fd,b,0,n,pos)===n,'Truncated GLB');return b};
 try{
  const head=read(0,20);
  ensure(head.toString('ascii',0,4)==='glTF'&&head.readUInt32LE(4)===2&&head.readUInt32LE(8)===size,'Invalid GLB 2 header');
  const n=head.readUInt32LE(12);
  ensure(n>0&&n<64*1024*1024&&20+n<=size&&head.readUInt32LE(16)===0x4e4f534a,'Invalid JSON chunk');
  let j;
  try{j=JSON.parse(read(20,n).toString())}catch{ensure(false,'Invalid GLB JSON')}
  ensure(j?.asset?.version==='2.0','Expected glTF 2.0 asset');
  const nodeLayout=hierarchy?layout(j):undefined;
  let bin=0;
  if(size>n+20){
    const b=read(n+20,8);bin=b.readUInt32LE();
    ensure(b.readUInt32LE(4)===0x004e4942&&bin+n+28<=size,'Bad BIN chunk');
  }
  const external=[...(j.buffers??[]),...(j.images??[])].filter(b=>b.uri&&!b.uri.startsWith('data:')).map(b=>b.uri);
  if(strict){
   ensure(!external.length,'Use a standalone embedded GLB');
   ensure(!(j.extensionsUsed||[]).includes('KHR_animation_pointer')&&!(j.extensionsRequired||[]).includes('KHR_animation_pointer'),'Unsupported animation pointer');
   ensure(j.meshes?.length,'No renderable mesh');
   ensure(j.buffers?.length===1&&bin>0&&int(j.buffers[0].byteLength)&&j.buffers[0].byteLength<=bin,'Buffer out of bounds');
   for(const b of j.bufferViews||[])ensure(b.buffer===0&&int(b.byteOffset??0)&&int(b.byteLength)&&b.byteLength+(b.byteOffset??0)<=j.buffers[0].byteLength&&(b.byteStride===undefined||int(b.byteStride)&&b.byteStride>=4&&b.byteStride<=252&&b.byteStride%4===0),'Buffer view out of bounds');
   for(const im of j.images??[])ensure(im.uri?.startsWith('data:')||!!j.bufferViews?.[im.bufferView],'Missing embedded image');
   for(const a of j.accessors??[]){
     const {width,bytes,needed}=component(a);
     const b=j.bufferViews?.[a.bufferView];
     const fits=(view,start,count,stride,span)=>view&&int(start)&&int(stride)&&stride>=span&&start+(count-1)*stride+span<=view.byteLength;
     ensure(int(a.count)&&a.count>0&&Number.isFinite(width)&&int(a.byteOffset??0)&&(a.byteOffset??0)%bytes===0,'Invalid accessor layout');
     if(a.bufferView!==undefined)ensure(fits(b,a.byteOffset??0,a.count,b?.byteStride??width,needed),'Accessor exceeds its buffer view');
     if(a.sparse){
      const s=a.sparse,idxBytes=({5121:1,5123:2,5125:4})[s.indices?.componentType];
      ensure(int(s.count)&&s.count>0&&s.count<=a.count&&idxBytes&&fits(j.bufferViews?.[s.indices.bufferView],s.indices.byteOffset??0,s.count,idxBytes,idxBytes)
       &&fits(j.bufferViews?.[s.values?.bufferView],s.values?.byteOffset??0,s.count,width,needed),'Invalid sparse accessor');
     }
   }
  }
  const images=(j.images??[]).map((image,index)=>{
   const view=j.bufferViews?.[image.bufferView];
   const data=view?read(28+n+(view.byteOffset??0),view.byteLength):image.uri?.startsWith('data:')?Buffer.from(image.uri.split(',')[1]??'','base64'):null;
   return {index,name:image.name??'',mime:image.mimeType,bytes:data?.length??0,sha256:data?hash(data):null,...dimensions(data??Buffer.alloc(0))};
  });
  const rigs=(j.skins??[]).map((skin,i)=>{
   const joints=skin.joints??[];
   if(strict)ensure(joints.length>0&&joints.every(k=>int(k)&&j.nodes?.[k])&&new Set(joints).size===joints.length,'Invalid skin joint list');
   if(strict&&skin.inverseBindMatrices!==undefined)ensure(j.accessors?.[skin.inverseBindMatrices]?.type==='MAT4'&&j.accessors[skin.inverseBindMatrices].count>=joints.length,'Invalid inverse bind matrices');
   return {name:skin.name??'skin_'+i,bones:joints.map(k=>j.nodes?.[k]?.name??'#'+k),count:joints.length};
  });
  // Read *animation timestamps* from the embedded buffer. The Blender import
  // stage needs the same integral time base for sampled animation exports.
  const timelines=new Map();
  let timelineKeys=0;
  function timeline(index){
   if(timelines.has(index))return timelines.get(index);
   const a=j.accessors?.[index],view=j.bufferViews?.[a?.bufferView];
   if(strict)ensure(a?.type==='SCALAR'&&a.componentType===5126,'Expected floating-point animation timestamps');
   if(!bin||!view||a.sparse||a.count>200000||timelines.size>=512||timelineKeys+a.count>1e6)return null;
   const stride=view.byteStride??4,span=(a.count-1)*stride+4;
   if(span>4*1024*1024)return null;
   const bytes=read(n+28+(view.byteOffset??0)+(a.byteOffset??0),span);
   timelineKeys+=a.count;
   const times=[];
   let prior=-Infinity;
   for(let k=0;k<a.count;k++){
    const t=bytes.readFloatLE(k*stride);
    if(strict)ensure(Number.isFinite(t)&&t>=0&&t>prior,'Non-monotonic or invalid animation time');
    times.push(t);prior=t;
   }
   const spanSec=times.at(-1)-times[0],rate=spanSec>0?(a.count-1)/spanSec:0;
   const nearest=Math.round(rate);
   const aligned=fps=>times.every(time=>Math.abs(time*fps-Math.round(time*fps))<=Math.max(.0001,Math.abs(time*fps)*1.4e-7));
   const regular=a.count>=3&&nearest>0&&nearest<=240&&Math.abs(nearest-rate)<.001&&aligned(nearest);
   const clock={regular_hz:regular?nearest:null,keys:a.count,start:times[0],end:times.at(-1)};
   timelines.set(index,{clock,aligned});
   return timelines.get(index);
  }
  const motions=(j.animations??[]).map((a,i)=>{
   const paths={};
   for(const channel of a.channels??[]){
    const field=channel.target?.path,s=a.samplers?.[channel.sampler];
    if(strict)ensure(['translation','rotation','scale','weights'].includes(field)&&s&&j.accessors?.[s.input]&&j.accessors?.[s.output],'Invalid animation channel');
    paths[field]=(paths[field]??0)+1;
   }
   const clocks=[...new Set((a.samplers??[]).map(s=>s.input))].map(x=>timeline(x)?.clock??null);
   return {name:a.name??'',index:i,channels:a.channels?.length??0,paths,clocks};
  });
  // Tangent W controls the bitangent sign. Measure its distribution over
  // indexed triangle corners to remain stable under harmless vertex splits.
  // Opaque compression, sparse accessors and oversized inputs stay unmeasured.
  let scanned=0;
  function orientation(pr,count,mode,indices){
   if(pr.attributes?.TANGENT===undefined)return undefined;
   const a=j.accessors?.[pr.attributes.TANGENT],v=j.bufferViews?.[a?.bufferView];
   const iv=j.bufferViews?.[indices?.bufferView];
   if(strict)ensure(a?.type==='VEC4','Expected a four-component tangent');
   if(!bin||!v||!a||a.componentType!==5126||a.sparse||mode!==4||
      indices&&(!iv||indices.sparse)||pr.extensions?.KHR_draco_mesh_compression||
      [v,iv].some(view=>view?.extensions?.EXT_meshopt_compression||view?.extensions?.KHR_meshopt_compression)||
      count+scanned>12000000||!int(count)||!int(a.count))return null;
   const width=v.byteStride??16,indexSize=indices?component(indices).bytes:0,step=iv?.byteStride??indexSize;
   const bytes=width*(a.count-1)+16,indexLen=indices?(count-1)*step+indexSize:0;
   if(indexLen+bytes>96*1024*1024||indices&&![1,2,4].includes(indexSize))return null;
   const frame=read(n+28+(v.byteOffset??0)+(a.byteOffset??0),bytes);
   const ix=indices?read(n+28+(iv.byteOffset??0)+(indices.byteOffset??0),indexLen):null;
   let positive=0,negative=0,other=0;
   for(let corner=0;corner<count;corner++){
    const id=ix?ix.readUIntLE(corner*step,indexSize):corner;
    if(id>=a.count){if(strict)ensure(false,'Index exceeds tangent accessor');return null}
    const w=frame.readFloatLE(id*width+12);
    if(w===1)positive++;else if(w===-1)negative++;else other++;
   }
   scanned+=count;
   return {positive,negative,other};
  }
  const meshes=(j.meshes??[]).map((m,i)=>{
   if(strict)ensure(Array.isArray(m.primitives)&&m.primitives.length>0,'Mesh has no primitives');
   const counts=m.primitives.map(t=>t.targets?.length??0);
   const morphs=Math.max(0,...counts);
   const target_names=m.extras?.targetNames??[];
   if(strict)ensure(counts.every(x=>x===morphs)&&Array.isArray(target_names)&&target_names.every(x=>typeof x==='string'),'Inconsistent morph targets');
   let vertices=0,triangles=0;
   const attributes=[],primitives=[];
   for(const pr of m.primitives){
    const v=j.accessors?.[pr.attributes?.POSITION],idx=j.accessors?.[pr.indices];
    if(strict)ensure(v&&(pr.indices===undefined||idx)&&(!Number.isInteger(pr.material)||j.materials?.[pr.material]),'Invalid mesh reference');
    if(strict){
     ensure(v.type==='VEC3'&&(!idx||(idx.type==='SCALAR'&&[5121,5123,5125].includes(idx.componentType))),'Invalid positions or indices');
     for(const fields of [pr.attributes,...(pr.targets??[])])for(const a of Object.values(fields))ensure(int(a)&&j.accessors[a]?.count===v.count,'Attribute length differs from positions');
    }
    vertices+=v?.count||0;
    attributes.push(Object.keys(pr.attributes??{}).sort());
    const count=idx?.count??v?.count??0,mode=pr.mode??4;
    const faces=mode===4?Math.floor(count/3):mode===5||mode===6?Math.max(0,count-2):0;
    if(strict)ensure(int(mode)&&mode<=6&&(mode!==4||count%3===0),'Invalid primitive mode or incomplete triangle');
    triangles+=faces;
    primitives.push({mode,material:pr.material??null,vertices:v?.count??0,triangles:faces,tangent_signs:orientation(pr,count,mode,idx)});
   }
   return {index:i,name:m.name??'mesh_'+i,vertices,triangles,morphs,target_names,counts,attributes,primitives,has_tangents:attributes.some(a=>a.includes('TANGENT')),normal:attributes.every(a=>a.includes('NORMAL')),tangent:attributes.every(a=>a.includes('TANGENT')),skinned:attributes.every(a=>a.includes('JOINTS_0')&&a.includes('WEIGHTS_0')),names_complete:target_names.length===morphs&&new Set(target_names).size===morphs&&target_names.every(x=>!!x.trim()),uv:m.primitives.every(p=>p.attributes?.TEXCOORD_0!==undefined)};
  });
  const known=[...timelines.values()],sampleRates=known.map(t=>t.clock.regular_hz).filter(Boolean);
  const fps=sampleRates.length&&!motions.some(m=>m.clocks.includes(null))?Array.from({length:240},(_,i)=>i+1)
   .find(hz=>sampleRates.every(rate=>hz%rate===0)&&known.every(t=>t.aligned(hz)))??null:null;
  const skin_bindings=[];
  if(rigs.length){
   const animated=new Map(),occurrences=new Map();
   for(const n of j.nodes??[])if(n.name)occurrences.set(n.name,(occurrences.get(n.name)??0)+1);
   const joints=new Set((j.skins??[]).flatMap(s=>s.joints??[]));
   for(const a of j.animations??[])for(const c of a.channels??[]){
    const target=c.target;if(!target)continue;
    const set=animated.get(target.node)??new Set();set.add(target.path);animated.set(target.node,set);
   }
   for(const [i,n] of (j.nodes??[]).entries()){
    if(n.skin===undefined)continue;
    const m=meshes[n.mesh],paths=animated.get(i);
    if(strict)ensure(!!rigs[n.skin]&&!!m?.skinned,'Missing skin, joint attributes or skinned mesh');
    const only_weights=!!(m?.morphs&&m?.names_complete&&n.name&&occurrences.get(n.name)===1&&!joints.has(i)&&
     Object.keys(n).every(k=>['name','mesh','skin'].includes(k))&&paths?.size===1&&paths.has('weights'));
    skin_bindings.push({node:n.name??'#'+i,mesh:m?.name,skin:n.skin,only_weights});
   }
  }
  // Fingerprint PBR values using image content, not exporter-specific texture indices.
  const materialData=(v,k='',depth=0,samplers=true)=>{
   if(!samplers&&typeof v==='number')return Math.fround(v);
   ensure(depth<32,'Material extension nesting too deep');
   if(Array.isArray(v))return v.map(x=>materialData(x,'',depth+1,samplers));
   if(!v||typeof v!=='object')return v;
   const out=Object.create(null);
   for(const key of Object.keys(v).sort()){
    if(key==='extras'||key==='name')continue;
    if(key==='index'&&/Texture$/.test(k)){
     const t=j.textures?.[v.index],img=t?.extensions?.KHR_texture_basisu?.source??t?.extensions?.EXT_texture_webp?.source??t?.source;
     if(strict)ensure(!!t&&!!images[img],'Material points to a missing texture');
     out.image_sha256=images[img]?.sha256??null;
     if(samplers)out.sampler=materialData({wrapS:10497,wrapT:10497,...j.samplers?.[t?.sampler]},'',depth+1);
    }else out[key]=materialData(v[key],key,depth+1,samplers);
   }
   return out;
  };
  return {file,size,sha256:sha(file),...(hierarchy?{hierarchy:nodeLayout}:{}),meshes,images,rigs,motions,fps,skin_bindings,vertices:meshes.reduce((a,x)=>a+x.vertices,0),triangles:meshes.reduce((a,x)=>a+x.triangles,0),nodes:j.nodes?.length??0,
    lights:j.extensions?.KHR_lights_punctual?.lights?.length??0,cameras:j.cameras?.length??0,
    materials:(j.materials??[]).map(m=>({name:m.name,pbr_digest:hash(JSON.stringify(materialData({alphaMode:'OPAQUE',doubleSided:false,alphaCutoff:.5,...m},'',0,false))),declaration_digest:hash(JSON.stringify(materialData(m))),double_sided:m.doubleSided??false,alpha_mode:m.alphaMode??'OPAQUE',base_color:m.pbrMetallicRoughness?.baseColorFactor??[1,1,1,1],metallic:m.pbrMetallicRoughness?.metallicFactor??1,roughness:m.pbrMetallicRoughness?.roughnessFactor??1,base_texture:m.pbrMetallicRoughness?.baseColorTexture?.index,normal:m.normalTexture?.index,orm:m.pbrMetallicRoughness?.metallicRoughnessTexture?.index,...(m.extensions?.KHR_materials_anisotropy?{anisotropy_strength:m.extensions.KHR_materials_anisotropy.anisotropyStrength??0}:{})})),
    embedded_images:(j.images??[]).filter(x=>x.bufferView!==undefined||x.uri?.startsWith('data:')).length,external,
    extensionsUsed:j.extensionsUsed||[],extensionsRequired:j.extensionsRequired||[],skins:j.skins?.length??0,animations:(j.animations??[]).map(a=>a.name??'')};
 }finally{fs.closeSync(fd)}
}
