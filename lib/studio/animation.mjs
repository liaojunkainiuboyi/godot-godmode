import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {root,godot,invalid,fault,readJSON} from '../config.mjs';
import {exec,nint,str,sha,bounded,projectPath,separateReport} from './util.mjs';
import {inspectGLB} from './glb.mjs';
import {importEnv} from '../import-env.mjs';

const id=x=>JSON.stringify([x.type,x.name,x.target,x.occurrence]);
function summarize(track,threshold){
 const moving=[],counts={mesh:0,morph:0,bone:0};
 for(const [j,target] of track.channels.entries()){
  counts[target.type]++;
  const first=track.samples[0][j];
  let peak=0,when=0,min=first[0],max=first[0];
  for(const [i,row] of track.samples.entries()){
   const data=row[j];
   if(data.length!==first.length||!data.every(Number.isFinite))throw fault('ANIMATION_CHECK','Invalid Godot transform');
   min=Math.min(min,data[0]);max=Math.max(max,data[0]);
   const d=Math.max(...data.map((x,k)=>Math.abs(x-first[k])));
   if(d>peak){peak=d;when=i}
  }
  if(peak>threshold)moving.push({...target,peak,when,...(target.type==='morph'?{min,max}:{})});
 }
 return {name:track.clip,length:track.length,clips:track.clips,tracks:track.tracks.length,channels:counts,samples:track.samples.length,
   moved:moving.length,moving:moving.slice(0,32),truncated:moving.length>32};
}
export function comparePoses(reference,candidate,{tolerance=1e-4,time_tolerance=1e-4,strict_paths=false}={}){
 const source=new Map(reference.channels.map((x,i)=>[id(x),i]));
 const targets=new Map(candidate.channels.map((x,i)=>[id(x),i]));
 const added=candidate.channels.filter(x=>!source.has(id(x))),missing=reference.channels.filter(x=>!targets.has(id(x)));
 const renamed=[],first=[],maximum={origin:0,basis:0,morph:0};
 const peaks={},mismatches=new Set();
 let compared=0,worst=null;
 if(reference.samples.length!==candidate.samples.length)invalid('Pose checks require the same sampling rate');
 for(const [a,ch] of reference.channels.entries()){
  const b=targets.get(id(ch));
  if(b===undefined)continue;
  if(ch.path!==candidate.channels[b].path&&!renamed.some(x=>x.source===ch.path&&x.candidate===candidate.channels[b].path))renamed.push({name:ch.name,source:ch.path,candidate:candidate.channels[b].path});
  compared++;
  for(const [i,row] of reference.samples.entries()){
   const actual=candidate.samples[i][b],base=row[a];
   if(base.length!==actual.length)throw fault('ANIMATION_CHECK','Invalid sample width');
   for(let j=0;j<base.length;j++){
    const delta=Math.abs(base[j]-actual[j]),kind=ch.type==='morph'?'morph':j<3?'origin':'basis';
    if(delta>maximum[kind]){
     maximum[kind]=delta;
     peaks[kind]={sample:i,channel:ch,component:j,before:base[j],after:actual[j],delta};
     if(!worst||delta>worst.delta)worst=peaks[kind];
    }
    if(delta>tolerance&&!mismatches.has(i)){
     mismatches.add(i);
     first.push({sample:i,seconds:i*reference.length/(reference.samples.length-1),channel:ch,component:j,before:base[j],after:actual[j],delta});
    }
   }
  }
 }
 first.sort((x,y)=>x.sample-y.sample);
 const duration_delta=Math.abs(reference.length-candidate.length);
 return {passed:compared>0&&(!strict_paths||!renamed.length)&&!added.length&&!missing.length&&duration_delta<=time_tolerance&&!mismatches.size,
  strict_paths,compared,checked:compared*reference.samples.length,tolerance,time_tolerance,duration_delta,maximum,peaks,worst,renamed,
  added,missing,different_samples:mismatches.size,first_difference:first[0]??null};
}
export const engineClip=name=>name.replace(/[.:@\/"%,\[]/g,'_');
export function resolveClips(required,source,actual){
 const remaining=actual.slice(),pairs=[],absent=[];
 for(const name of required){
  const key=engineClip(name);
  if(source.filter(x=>engineClip(x)===key).length>1){absent.push(name);continue}
  const slot=remaining.includes(name)?remaining.indexOf(name):remaining.indexOf(key);
  if(slot<0)absent.push(name);else pairs.push({name,engine:remaining.splice(slot,1)[0]});
 }
 return {absent,pairs};
}
export async function run({p,o}){
 const allowed='file reference clip samples tolerance time_tolerance require_motion imported strict_paths'.split(' ');
 if(Object.keys(o).some(x=>!allowed.includes(x)))invalid('Unknown animation check option');
 for(const k of ['require_motion','imported','strict_paths'])if(k in o&&typeof o[k]!=='boolean')invalid('Use boolean '+k);
 const clip='clip'in o?str(o.clip,'clip'):'';
 const samples=nint(o.samples??33,2,601);
 const tolerance=bounded(o.tolerance??.0001,0,1);
 const time_tolerance=bounded(o.time_tolerance??.0001,0,1);
 const imported=!!o.imported;
 const entries=('reference'in o?[o.reference,o.file]:[o.file]).map(v=>{
  str(v,'GLB');
  if(imported&&!v.startsWith('res://'))invalid('Use imported project GLBs for this mode');
  const file=path.isAbsolute(v)?v:projectPath(p,v);
  if(!file.toLowerCase().endsWith('.glb')||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())invalid('Expected a GLB file');
  separateReport(p.report_path,file);
  const original=inspectGLB(file);
  if(!original.motions.length)invalid('The GLB contains no animation');
  if(clip&&original.animations.filter(v=>engineClip(v)===engineClip(clip)).length>1)invalid('Ambiguous clip name after Godot normalization');
  if(imported&&!fs.existsSync(file+'.import'))invalid('Import the GLB in Godot before checking imported poses');
  return {file,sha256:original.sha256,input:{file:imported?v:file,imported}};
 });
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'gp-pose-'));
 const req=path.join(folder,'request.json'),res=path.join(folder,'result.json');
 try{
  fs.writeFileSync(req,JSON.stringify({clip,samples,sources:entries.map(r=>r.input)}));
  if(!imported)fs.writeFileSync(path.join(folder,'project.godot'),'config_version=5\n[application]\nconfig/name="GP Pose"\n');
  const engine=godot(p),cwd=imported?p.project_path:folder;
  const task=await exec(engine,['--headless','--path',cwd,'--script',path.join(root,'lib/studio/animation.gd'),'--',req,res],{cwd,env:importEnv(engine),timeout:p.timeout});
  const result=readJSON(res);
  if(task.exit||!result?.ok||result.results.length!==entries.length||/^(?:SCRIPT |SHADER )?ERROR:/m.test(task.log))
   throw fault('ANIMATION_CHECK','Cannot evaluate these GLB poses in Godot',{exit:task.exit,reason:result?.results?.find(x=>x.error),log:task.log.slice(-1500)});
  if(entries.some(t=>sha(t.file)!==t.sha256))throw fault('CONFLICT','GLB changed during sampling');
  const [a,b]=result.results;
  const summary=summarize(b??a,tolerance);
  const diff=b?comparePoses(a,b,{tolerance,time_tolerance,strict_paths:!!o.strict_paths}):undefined;
  const meta={requested_clip:clip||null,passed:(diff?.passed??true)&&(!o.require_motion||summary.moved>0),engine:result.engine,imported,
   inputs:entries.map(({file,sha256})=>({file,sha256})),candidate:summary,reference:b?summarize(a,tolerance):undefined,comparison:diff,
   scope:'Uniform samples over each clip. Mesh transforms, global bone poses and morph weights by resource name and occurrence. Path changes are reported. Vertex deformation, pixels and unsampled times require separate checks.'};
  return {...meta,full_report:{...meta,raw:result.results}};
 }finally{
  fs.rmSync(folder,{recursive:true,maxRetries:4,retryDelay:120,force:true});
 }
}
