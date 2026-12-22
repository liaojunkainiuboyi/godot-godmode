import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {root,godot,fault,readJSON,endpoint} from '../config.mjs';
import {outsideRequest,checkCancelled} from '../requests.mjs';
import {exec,nint,until} from './util.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const ms=seconds=>Number((seconds*1000).toFixed(6));
function metrics(values){
 if(!values.length)return null;
 const sorted=values.toSorted((a,b)=>a-b);
 return {mean:values.reduce((sum,x)=>sum+x,0)/values.length,median:sorted[Math.floor(sorted.length/2)],p95:sorted[Math.ceil(sorted.length*.95)-1],peak:sorted.at(-1)};
}
export function decode(result,limit){
 const {signatures,total,frames,visual,hardware,messages}=result;
 if(!total?.length)throw fault('PROFILE_UNAVAILABLE','Godot did not send profile_total',{messages,frames:frames.length});
 if(!frames.length||result.sampled_frames!==frames.length||result.schema_errors||result.time_mismatches||!result.sampled)
  throw fault('PROFILE_SCHEMA','Cannot reconcile function counters with their sampled frames',{frames:frames.length,parsed:result.sampled_frames,invalid:result.schema_errors,mismatched:result.time_mismatches});
 let j=7,servers=[],accumulated=[];
 for(let i=0;i<total[6];i++){
  const name=total[j++],n=total[j++],values=[];
  for(let k=0;k<n;k+=2)values.push({name:total[j++],ms:ms(total[j++])});
  servers.push({name,values});
 }
 const size=total[j++];
 if(!Number.isInteger(size)||size%5||j+size!==total.length)throw fault('PROFILE_SCHEMA','Unknown debugger counters');
 while(j<total.length){
  const id=total[j++],name=signatures[id]??String(id),calls=total[j++],self=ms(total[j++]),inclusive=ms(total[j++]),internal=ms(total[j++]);
  accumulated.push({name,calls,self_ms:self,inclusive_ms:inclusive,internal_ms:internal,avg_self_us:calls?self*1000/calls:null});
 }
 const functions=Object.entries(result.sampled).map(([id,row])=>{
  if(!Array.isArray(row)||row.length!==6||!row.every(Number.isFinite))throw fault('PROFILE_SCHEMA','Missing function counters');
  const [calls,self,inclusive,internal,samples,peak]=row;
  return {name:signatures[id]??String(id),calls,self_ms:ms(self),inclusive_ms:ms(inclusive),internal_ms:ms(internal),
   avg_self_us:calls?self*1e6/calls:null,reported_frames:samples,peak_frame_self_ms:ms(peak)};
 }).sort((a,b)=>b.self_ms-a.self_ms);
 const scriptTime=ms(frames.reduce((v,row)=>v+row[5],0));
 const functionTime=functions.reduce((v,f)=>v+f.self_ms,0);
 if(!Number.isFinite(scriptTime)||Math.abs(scriptTime-functionTime)>Math.max(.002*frames.length,scriptTime*.00005))
  throw fault('PROFILE_SCHEMA','Sampled function time is inconsistent with frame counters');
 const delta=ms(total[5]-scriptTime/1000);
 const warnings=[];
 const dropped=(messages['servers:profile_frame']??frames.length)-frames.length;
 const visualDropped=(messages['visual:profile_frame']??visual.length)-visual.length;
 if(dropped>0||visualDropped>0)warnings.push('SAMPLE_LIMIT');
 if(result.at_limit)warnings.push('FUNCTION_LIMIT');
 if(Math.abs(delta)>Math.max(1,scriptTime*.1))warnings.push('ACCUMULATED_DIFFERS_FROM_FRAMES');
 const scopes=new Map();
 for(const frame of visual){
  // Each entry is a timestamp, not a duration. Consecutive markers
  // delimit a span. Skip empty and nested aggregate markers.
  if(frame.length!==frame[1]+2)continue;
  for(let i=2;i+5<frame.length;i+=3){
   const label=frame[i];
   if(!label||label.startsWith('<')||label.startsWith('>'))continue;
   const cpu=frame[i+4]-frame[i+1],gpu=frame[i+5]-frame[i+2];
   if(cpu<0||gpu<0||(!gpu&&!cpu))continue;
   if(!scopes.has(label))scopes.set(label,{cpu:[],gpu:[]});
   const s=scopes.get(label);s.cpu.push(cpu);s.gpu.push(gpu);
  }
 }
 const spans=[...scopes.entries()].map(([name,a])=>({name,samples:a.gpu.length,cpu_ms:metrics(a.cpu),gpu_ms:metrics(a.gpu)})).sort((a,b)=>b.gpu_ms.mean-a.gpu_ms.mean);
 const scripts=functions.filter(f=>f.name.startsWith('res://')&&!f.name.includes('addons/godot_pipeline/'));
 const summary={duration_ms:result.duration_ms,native:result.native,frames:frames.length,visual_frames:visual.length,hardware,script_ms:scriptTime,
  source:'servers:profile_frame',accumulated_ms:ms(total[5]),accumulated_delta_ms:delta,warnings,
  unsampled_frames:dropped,unsampled_visual_frames:visualDropped,frames_at_function_limit:result.at_limit,
  functions:functions.length,game_functions:scripts.length,frame_ms:metrics(frames.map(x=>x[1]*1000)),script_frame_ms:metrics(frames.map(x=>x[5]*1000))};
 return {summary,top:functions.slice(0,limit),game:scripts.slice(0,limit),render:spans.slice(0,limit),full_report:{summary,functions,servers,spans,raw:result,accumulated_functions:accumulated}};
}
export async function profile({base,o,p,execute}){
 const duration=nint(o.duration_ms??2000,120,60000),limit=nint(o.limit??15,1,512),headless=o.headless??true;
 const instance='prof_'+randomBytes(5).toString('hex');
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'gp-profile-'));
 const ready=path.join(folder,'start.signal');
 fs.writeFileSync(path.join(folder,'project.godot'),'config_version=5\n[application]\nconfig/name="Pipeline Profiler"\n');
 let port,finished,failed,owned;
 const helper=exec(godot(p),['--headless','--max-fps','120','--path',folder,'--script',path.join(root,'lib/studio/profile_peer.gd'),'--',
  String(duration),headless?'0':'1',o.native?'1':'0',String(p.timeout),ready],{timeout:p.timeout,onData:chunk=>{
   const m=chunk.match(/GP_PORT (\d+)/);if(m)port=+m[1]
  }}).then(x=>finished=x,e=>failed=e);
 const call=(op,options={})=>execute('runtime.'+op,{...base,instance,...options});
 try{
  await until(()=>{if(failed)throw failed;if(finished)throw fault('PROFILE_PEER',finished.log.slice(-900));return port},10000);
  const launch=await call('launch',{wait:true,headless,remote_debug_port:port,max_fps:nint(o.max_fps??60,1,360),...(o.scene?{scene:o.scene}:{})});
  owned=launch.pid;
  if(o.settle_ms)await delay(nint(o.settle_ms,1,30000));
  checkCancelled();
  fs.writeFileSync(ready,'1');
  await helper;
  if(failed)throw failed;
  const result=readJSON(path.join(folder,'result.json'));
  if(finished.exit!==0||!result)throw fault('PROFILE_PEER','Cannot decode profiler response',finished.log.slice(-1500));
  return {scene:launch.scene,instance,...decode(result,limit)};
 }finally{
  await outsideRequest(async()=>{
   const end=endpoint({...base,instance},'runtime');
   if(end&&(!owned||end.pid===owned))await call('stop');
   if(!finished&&!failed)await Promise.race([helper,delay(950)]);
   if(finished||failed)fs.rmSync(folder,{force:true,recursive:true,maxRetries:3});
  });
 }
}
