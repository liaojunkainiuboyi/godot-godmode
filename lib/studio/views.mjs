import path from 'node:path';
import fs from 'node:fs';
import {invalid} from '../config.mjs';
import {sha,name,exists,receipt,vec,bounded,nint,outDir} from './util.mjs';

function targets(o,bounds){
 if(o.targets){
  if(!Array.isArray(o.targets)||!o.targets.length||o.targets.length>64)invalid('Supply 1..64 cameras');
  return o.targets.map(t=>{
   if(!t||typeof t!=='object')invalid('Invalid camera');
   const key=name(t.name);
   const pos=vec(t.pos),look_at=vec(t.look_at);
   if(pos.every((x,i)=>x===look_at[i]))invalid('Camera target coincides with position');
   return {name:key,pos,look_at,fov:bounded(t.fov??60,5,160,'camera FOV')};
  });
 }
 if(!bounds?.size)invalid('No visible mesh bounds for automatic cameras');
 const count=nint(o.count??4,1,32),size=Math.hypot(...bounds.size);
 const distance=bounded(o.distance??Math.max(.75,size*1.15),.01,1e6);
 const [x,y,z]=bounds.center;
 return Array.from({length:count},(_,i)=>{
  const angle=(o.yaw??0)*Math.PI/180+2*Math.PI*i/count;
  return {name:'view-'+String(i+1).padStart(2,'0'),pos:[x+distance*Math.sin(angle),y+distance*.22,z+distance*Math.cos(angle)],look_at:[x,y,z],fov:55};
 });
}
function files(dir){
 return fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()&&/\.png$/i.test(x.name)).map(e=>e.name).sort();
}
export async function views({o,op,call,live}){
 const dir=outDir(o.dir),ref=o.reference_dir;
 const have=op==='views';
 if(!have&&!ref)invalid('Need reference_dir');
 if(ref&&(!path.isAbsolute(ref)||!fs.statSync(ref,{throwIfNoEntry:false})?.isDirectory()||fs.realpathSync(ref)===dir))invalid('Use separate existing reference and output directories');
 let specs=[],captured=[];
 if(have){
  const survey=o.targets?null:await call('world.survey',{options:{...(o.path?{path:o.path}:{}),...(o.query?{query:o.query}:{}),limit:1}});
  specs=targets(o,survey?.bounds);
  if(!o.targets&&o.path&&o.avoid_obstacles!==false){
   specs=(await live('runtime','world.viewpoints',{path:o.path,targets:specs,padding:bounded(o.padding??.18,.02,1)})).targets;
   if(specs.some(t=>t.occluded))invalid('No clear angle for '+specs.filter(t=>t.occluded).map(t=>t.name).join(', ')+'. Choose explicit targets.');
  }
  if(new Set(specs.map(t=>t.name.toLowerCase())).size!==specs.length)invalid('Distinct camera names required');
  for(const t of specs){
   const file=path.join(dir,t.name+'.png');
   if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink()||exists(file)&&o.overwrite!==true)invalid('Choose new output files or overwrite=true');
  }
  for(const {name:key,pos,look_at,fov} of specs){
   const file=path.join(dir,key+'.png');
   const shot=await call('runtime.capture',{pos,look_at,fov,output_path:file,max_resolution:nint(o.max_resolution??1280,64,8192),settle_frames:nint(o.settle_frames??35,1,180)});
   captured.push({name:key,...shot,file,sha256:sha(file)});
  }
 }
 const checks=[];
 if(ref){
  const actual=have?specs.map(t=>t.name+'.png'):files(dir);
  if(!actual.length)invalid('No PNG captures in dir');
  const expected=files(ref);
  for(const img of new Set([...expected,...actual])){
   if(!expected.includes(img)||!actual.includes(img)){
    checks.push({name:img,passed:false,reason:expected.includes(img)?'missing_capture':'missing_reference'});
    continue;
   }
   const diff_path=path.join(dir,'differences',img);
   fs.mkdirSync(path.dirname(diff_path),{recursive:true});
   const args={actual:path.join(dir,img),reference:path.join(ref,img),diff_path,tolerance:o.tolerance??12,max_diff_ratio:o.max_diff_ratio??.01};
   if(o.ignore_rects)args.ignore_rects=o.ignore_rects;
   try{checks.push({name:img,...await call('runtime.compare',args)})}
   catch(e){
    if(e.errorCode!=='IMAGE_MISMATCH')throw e;
    checks.push({name:img,passed:false,...e.details});
   }
  }
 }
 const result={passed:checks.every(c=>c.passed),dir,reference_dir:ref,targets:specs,captured,checks};
 result.report=receipt(path.join(dir,have?'views.json':'comparisons.json'),result);
 return result;
}
