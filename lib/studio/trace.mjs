import {separateReport} from './util.mjs';
// The Godot bridge reads a table on one main-thread boundary, samples it
// before the next tick's events, and never serializes arbitrary Objects.
import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {fault,invalid,endpoint,validInstance} from '../config.mjs';
import {rpc} from '../bridge-client.mjs';
import {checkCancelled,abortSignal} from '../requests.mjs';
import {validateTape} from '../playtest.mjs';
import {bounded,nint,str,hash,privateFile} from './util.mjs';

const fmt='gp-physics-1';
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const bool=(o,...keys)=>{for(const key of keys)if(key in o&&typeof o[key]!=='boolean')invalid(key+' must be boolean')};
const allowed=(o,names)=>{
 for(const k in o)if(!names.split(' ').includes(k))invalid('Unexpected option '+k);
};
export function targets(items){
 if(!Array.isArray(items)||!items.length||items.length>128)invalid('Expected targets: [{path,props:[...]}]');
 let count=0;
 const seen=new Set();
 for(const row of items){
  if(!object(row)||str(row.path,'path').length>1024||!Array.isArray(row.props)||!row.props.length)invalid('Expected path and properties');
  allowed(row,'path props');
  for(const prop of row.props){
   if(str(prop,'property name').length>160||++count>128||/(^|[/_.-])(token|secret|password|private_key|credential|server|script)($|[/_.-])/i.test(prop))invalid('Choose up to 128 non-sensitive scalar properties');
   const tag=JSON.stringify([row.path,prop]);if(seen.has(tag))invalid('Repeated trace field');seen.add(tag);
  }
 }
 return count;
}
function read(v){
 if(typeof v!=='string')return v;
 if(!path.isAbsolute(v)||!v.toLowerCase().endsWith('.json')||privateFile(v))invalid('Use a public input JSON file with an absolute path');
 const stat=fs.lstatSync(v,{throwIfNoEntry:false});
 if(!stat?.isFile()||stat.size>16*1024*1024)invalid('Missing JSON data or file exceeds 16 MiB');
 try{return JSON.parse(fs.readFileSync(v,'utf8').replace(/^\uFEFF/,''))}catch{invalid('Invalid JSON file')}
}

export async function observe({o,live}){
 allowed(o,'targets since remember');
 targets(o.targets);bool(o,'remember');
 if('since'in o&&!/^[0-9a-f]{64}$/.test(str(o.since)))invalid('Use the revision from world.observe');
 return live('runtime','world.observe',o);
}
const widths={Vector2:2,Vector2i:2,Vector3:3,Vector3i:3,Vector4:4,Vector4i:4,Color:4,Quaternion:4,Rect2:4,Rect2i:4,Transform2D:6,Transform3D:12};
const goodCell=(v,t)=>t==='Nil'?v===null:t==='int'?Number.isSafeInteger(v):t==='float'?Number.isFinite(v):
 t==='bool'?typeof v==='boolean':['String','StringName','NodePath'].includes(t)?typeof v==='string'&&v.length<=4096:
 Object.hasOwn(widths,t)&&Array.isArray(v)&&v.length===widths[t]&&v.every(Number.isFinite);
function validateTable(fields){
 if(!Array.isArray(fields)||!fields.length||fields.length>128||fields.some(f=>!object(f)||!['path','prop','type'].every(k=>typeof f[k]==='string'&&f[k].length>0&&f[k].length<=1024))||
 new Set(fields.map(x=>JSON.stringify([x.path,x.prop]))).size!==fields.length)invalid('Malformed field list');
}
function checked(v,full=true){
 const source=read(v);
 const t=source?.trace??source;
 if(!object(t)||t.format!==fmt||!Number.isSafeInteger(t.hz)||t.hz<1||typeof t.scene!=='string'||!Number.isSafeInteger(t.ticks)||t.ticks<1||t.ticks>3600)invalid('Expected gp-physics-1 trace with scene, hz and ticks');
 validateTable(t.fields);
 if(full){
  if(!Array.isArray(t.rows)||t.rows.length!==t.ticks+1||t.rows.length*t.fields.length>120000)invalid('Incomplete physics trace');
  for(const row of t.rows)if(!Array.isArray(row)||row.length!==t.fields.length||!row.every((v,i)=>goodCell(v,t.fields[i].type)))invalid('Missing, non-finite or invalid typed trace sample');
 }
 return t;
}
const label=f=>f.path==='.'?f.prop:f.path+'.'+f.prop;
export function compareRow(fields,a,b,tolerance,tick,totals){
 for(let i=0;i<fields.length;i++){
  const x=a[i],y=b[i];
  if(x===y)continue;
  const delta=typeof x==='number'&&typeof y==='number'?Math.abs(x-y):Array.isArray(x)&&Array.isArray(y)?Math.max(...x.map((v,n)=>Math.abs(v-y[n]))):null;
  if(delta!==null){
   totals.max_abs_delta=Math.max(totals.max_abs_delta,delta);
   if(delta<=tolerance)continue;
  }
  totals.different_fields++;
  if(!totals.first_difference)totals.first_difference={tick,index:i,...fields[i],expected:x,actual:y,max_abs_delta:delta};
  if(totals.indices.length<32&&!totals.indices.includes(i))totals.indices.push(i);
 }
}
export const initial=()=>({different_fields:0,max_abs_delta:0,indices:[],first_difference:null});
function compare(a,b,tolerance){
 if(a.scene!==b.scene||a.hz!==b.hz||a.ticks!==b.ticks||!isDeepStrictEqual(a.fields,b.fields))throw fault('CONFLICT','Scene, physics rate, trace length and typed columns must match');
 const state=initial();
 let first=null,last=null,bad=0;
 for(let tick=0;tick<a.rows.length;tick++){
  const before=state.different_fields;
  compareRow(a.fields,a.rows[tick],b.rows[tick],tolerance,tick,state);
  if(before!==state.different_fields){
   if(first===null)first=tick;
   last=tick;bad++;
  }
 }
 return {passed:bad===0,tolerance,compared_ticks:a.ticks,samples:a.rows.length,divergent_samples:bad,first_tick:first,last_tick:last,...state,
  changed:state.indices.map(i=>label(a.fields[i]))};
}

function plan(o){
 const n=targets(o.targets);
 bool(o,'samples','reseed');
 const tape=read(o.tape);
 if(tape!==undefined)validateTape(tape);
 const frames=nint(o.frames??tape?.ticks,1,3600);
 if(tape&&tape.ticks!==frames)invalid('frames and tape.ticks differ');
 if((frames+1)*n>120000)invalid('Reduce observed fields or ticks (120,000 field samples maximum)');
 if(o.reseed&&(!tape||!Number.isSafeInteger(tape.seed)))invalid('A tape with seed is required to reseed');
 const body={targets:o.targets,frames,...(tape?{tape,reseed:o.reseed??false}:{})};
 return {body,frames,tape};
}
const epsilon=o=>bounded(o.tolerance??0,0,1e6,'tolerance');
const signature=data=>hash(JSON.stringify(data));
function metadata(t){
 return {format:t.format,scene:t.scene,ticks:t.ticks,hz:t.hz,fields:t.fields,samples:t.rows.length,
  state_sha256:signature([t.scene,t.hz,t.fields,t.rows]),initial:t.rows[0],final:t.rows.at(-1)};
}
function compatible(row,reference,frames){
 if(reference&&(!isDeepStrictEqual(reference.fields,row.fields)||row.scene!==reference.scene||row.hz!==reference.hz||frames!==reference.ticks))
  throw fault('CONFLICT','Baseline is incompatible with the requested trace. No ticks advanced.');
}
function requireSame(p,ep){
 if(!ep||endpoint(p,'runtime')?.token!==ep.token)throw fault('CONFLICT','Runtime changed during verification');
}
async function current(p,ep,fields,paused){
 if(!ep)throw fault('BRIDGE_UNREACHABLE','Launch the requested instance before observing it');
 const table=await rpc(p,'runtime','world.observe',{options:{targets:fields,remember:false}},p.timeout,ep);
 requireSame(p,ep);
 if(table.pid!==ep.pid||paused&&!table.paused)throw fault('BUSY','Pause each selected instance before tracing');
 return table;
}
async function capture(p,ep,before,body){
 requireSame(p,ep);
 const raw=await rpc(p,'runtime','qa.trace',{options:{...body,expected_tick:before.physics_ticks,expected_revision:before.revision}},p.timeout,ep);
 requireSame(p,ep);
 const t=checked(raw);
 if(!raw.paused||raw.pid!==ep.pid||raw.frame_before!==before.physics_ticks||raw.physics_ticks!==body.frames||
   raw.frame_after-raw.frame_before!==body.frames||!isDeepStrictEqual(before.values,t.rows[0])||
   body.tape&&raw.events_played!==body.tape.events.length)throw fault('INCOMPLETE','Trace did not match requested ticks, events or initial state');
 return raw;
}
async function trace({o,p}){
 allowed(o,'targets frames tape samples reseed reference tolerance');
 const {frames,tape,body}=plan(o);
 const ref=o.reference===undefined?null:checked(o.reference),tol=epsilon(o);
 separateReport(p.report_path,o.reference,o.tape);
 const ep=endpoint(p,'runtime'),before=await current(p,ep,o.targets,true);
 compatible(before,ref,frames);
 const {trace:t,...state}=await capture(p,ep,before,body);
 const verdict=ref?compare(ref,t,tol):null;
 const report={...state,summary:metadata(t),compared:!!ref,comparison:verdict,passed:verdict?.passed??true,trace:t,
   input_sha256:tape?signature(tape):null,offset:'0 = initial state. Tick N = after N physics updates, before events for index N.'};
 const {trace:_,...short}=report;
 return {...(o.samples?report:short),full_report:report};
}
export async function run(ctx){
 const {o,op,p}=ctx;
 if(op==='trace')return trace(ctx);
 if(op==='compare_trace'){
  allowed(o,'reference actual tolerance');
  separateReport(p.report_path,o.reference,o.actual);
  const a=checked(o.reference),b=checked(o.actual);
  return {...compare(a,b,epsilon(o)),reference:metadata(a).state_sha256,actual:metadata(b).state_sha256};
 }
 const stepping=op==='lockstep';
 allowed(o,stepping?'instances targets frames tape reseed samples tolerance':'instances targets tolerance wait_ms interval_ms stable');
 if(p.instance!==undefined)invalid('Use options.instances and omit outer instance');
 if(!Array.isArray(o.instances)||o.instances.length<2||o.instances.length>8||!o.instances.every(validInstance)||
   new Set(o.instances.map(x=>process.platform==='win32'?x.toLowerCase():x)).size!==o.instances.length)invalid('Choose 2..8 distinct named instances');
 targets(o.targets);
 const tol=epsilon(o);
 const peers=o.instances.map(instance=>{
  const q={...p,instance};return {p:q,instance,ep:endpoint(q,'runtime')};
 });
 if(peers.some(x=>!x.ep))throw fault('BRIDGE_UNREACHABLE','At least one selected runtime is offline. No commands issued.');
 if(new Set(peers.map(v=>v.ep.pid)).size!==peers.length)throw fault('CONFLICT','Expected distinct runtime processes');
 const sample=async()=>{
  const rows=await Promise.all(peers.map(x=>current(x.p,x.ep,o.targets,stepping)));
  if(rows.some(row=>row.hz!==rows[0].hz||row.scene!==rows[0].scene||!isDeepStrictEqual(row.fields,rows[0].fields)))throw fault('CONFLICT','Peer scenes, rates or fields differ');
  return rows;
 };
 if(stepping){
  const {body,tape}=plan(o),before=await sample();
  if(tape&&(tape.hz!==before[0].hz||tape.scene&&tape.scene!==before[0].scene))invalid('Input scene or physics rate mismatch');
  // Once issuing steps, await *all* participants even on error. An external
  // client can still interfere, and completed physics ticks cannot roll back.
  const results=await Promise.allSettled(peers.map((x,i)=>capture(x.p,x.ep,before[i],body)));
  if(results.some(r=>r.status==='rejected'))throw fault('PARTIAL_EXECUTION','Inspect all peers before retrying. No automatic replay.',{
    peers:results.map((r,i)=>({instance:peers[i].instance,pid:peers[i].ep.pid,before:before[i].physics_ticks,after:r.value?.frame_after,error:r.reason?.message}))});
  const rows=results.map((r,i)=>({instance:peers[i].instance,pid:r.value.pid,paused:r.value.paused,frame_before:r.value.frame_before,
   frame_after:r.value.frame_after,events:r.value.events_played??0,summary:metadata(r.value.trace),trace:r.value.trace}));
  const comparisons=rows.slice(1).map(x=>({instance:x.instance,...compare(rows[0].trace,x.trace,tol)}));
  const report={passed:comparisons.every(x=>x.passed),basis:rows[0].instance,comparisons,peers:rows,input_sha256:tape?signature(tape):null};
  return {...report,peers:o.samples?rows:rows.map(({trace,...v})=>v),full_report:report};
 }
 const ms=nint(o.wait_ms??0,0,120000),interval=nint(o.interval_ms??100,16,10000),stable=nint(o.stable??1,1,120);
 if(ms<(stable-1)*interval)invalid('wait_ms is too short for the requested stable samples');
 const start=performance.now(),history=[];
 let streak=0,rows;
 do{
  checkCancelled();
  rows=await sample();
  const comparisons=rows.slice(1).map((r,i)=>{
   const diff=initial();
   compareRow(r.fields,rows[0].values,r.values,tol,null,diff);
   return {instance:peers[i+1].instance,...diff};
  });
  const elapsed_ms=performance.now()-start,matched=comparisons.every(x=>x.different_fields===0);
  streak=matched?streak+1:0;
  history.push({elapsed_ms,matched,ticks:rows.map(r=>r.physics_ticks),comparisons});
  if(streak>=stable||elapsed_ms>=ms||history.length>=600)break;
  await delay(Math.min(interval,ms-elapsed_ms),undefined,{signal:abortSignal()});
 }while(true);
 const final={passed:streak>=stable,streak,required:stable,observations:history.length,latest:history.at(-1),
   basis:o.instances[0],peers:rows.map((r,i)=>({instance:peers[i].instance,pid:r.pid,paused:r.paused,revision:r.revision,values:r.values})),
   fields:rows[0].fields,tolerance:tol,scope:'Consecutive wall-clock samples of named properties. Use lockstep for per-tick comparisons.'};
 return {...final,full_report:{...final,history}};
}
