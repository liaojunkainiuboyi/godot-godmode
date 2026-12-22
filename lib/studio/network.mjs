import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {fault,invalid,endpoint,validInstance,alive} from '../config.mjs';
import {rpc,stop} from '../bridge-client.mjs';
import {checkCancelled,abortSignal,outsideRequest} from '../requests.mjs';
import {validate} from '../commands.mjs';
import {bounded,nint,str,projectPath} from './util.mjs';
import {targets,compareRow,initial} from './trace.mjs';

function only(o,keys){
 if(!o||Array.isArray(o)||typeof o!=='object'||Object.keys(o).some(k=>!keys.split(' ').includes(k)))invalid('Expected options: '+keys);
}
function plan({op,o,p,base}){
 const fresh=op==='session';
 only(o,(fresh?'players':'instances')+' path topology authority targets tolerance wait_ms interval_ms stable');
 if(p.instance!==undefined)invalid('Choose peers in options only');
 const players=fresh?o.players:o.instances;
 if(!Array.isArray(players)||players.length<2||players.length>8)invalid('Choose 2..8 named instances, server first');
 if(fresh)for(const row of players){
  only(row,'instance scene user_args seed max_fps language');
  validate('runtime.launch',{...base,...row,headless:true,wait:true});
  if(row.scene)projectPath(p,row.scene);
 }
 const names=fresh?players.map(v=>v.instance):players;
 if(!names.every(validInstance)||new Set(names.map(v=>process.platform==='win32'?v.toLowerCase():v)).size!==names.length)invalid('Instances must be distinct and named');
 if('authority'in o&&!names.includes(o.authority))invalid('Authority must be a named participant');
 if(o.topology!==undefined&&!['full','star'].includes(o.topology))invalid('Expected topology full or star');
 const body={path:str(o.path??'.','node path')};
 if('targets'in o){targets(o.targets);body.targets=o.targets}
 const tolerance=bounded(o.tolerance??0,0,1e6,'tolerance');
 const wait=nint(o.wait_ms??(fresh?5000:0),0,120000);
 const interval=nint(o.interval_ms??100,16,10000),stable=nint(o.stable??(fresh?2:1),1,120);
 if(wait<(stable-1)*interval)invalid('Allow time for consecutive observations');
 return {fresh,names,body,tolerance,wait,interval,stable,authority:o.authority,topology:o.topology??'full'};
}
function inspect(rows,opt){
 const {names,tolerance,authority,topology}=opt,ids=rows.map(v=>v.peer_id),errors=[];
 const reason=(i,code,expected,actual)=>errors.push({instance:names[i],code,expected,actual});
 const byId=new Set(ids);
 if(byId.size!==names.length)reason(0,'DISTINCT_IDS',names.length,byId.size);
 for(const [i,row] of rows.entries()){
  if(!row.connected){reason(i,'NOT_CONNECTED','connected',row.status);continue}
  if(row.server!==(i===0))reason(i,'ROLE',i?'client':'server',row.server?'server':'client');
  if(i===0?row.peer_id!==1:!(row.peer_id>1))reason(i,'IDENTITY',i?'>1':1,row.peer_id);
  if(row.transport!==rows[0].transport)reason(i,'TRANSPORT',rows[0].transport,row.transport);
  const expected=(i&&topology==='star'?[1]:ids.filter((_,j)=>j!==i)).sort((a,b)=>a-b);
  if(!isDeepStrictEqual(row.peers,expected))reason(i,'ROUTES',expected,row.peers);
  const owner=authority?ids[names.indexOf(authority)]:rows[0].authority;
  if(!byId.has(row.authority)||row.authority!==owner||row.local_authority!==(row.peer_id===owner))reason(i,'AUTHORITY',owner,row.authority);
  if(i&&row.state){
   if(!isDeepStrictEqual(row.state.fields,rows[0].state.fields))reason(i,'SCHEMA',rows[0].state.fields.length,row.state.fields.length);
   else{
    const diff=initial();
    compareRow(row.state.fields,rows[0].state.values,row.state.values,tolerance,null,diff);
    if(diff.different_fields)errors.push({instance:names[i],code:'STATE',different_fields:diff.different_fields,first:diff.first_difference});
   }
  }
 }
 return errors;
}
async function observe(ctx,opt,owned){
 const {p}=ctx,{names,body,wait,interval,stable,topology,tolerance}=opt;
 const peers=names.map((instance,i)=>{
  const q={...p,instance},ep=endpoint(q,'runtime');
  if(!ep)throw fault('BRIDGE_UNREACHABLE','No live runtime for '+instance);
  if(owned&&owned[i]?.ep.token!==ep.token)throw fault('CONFLICT','Owned game changed before observation');
  return {q,instance,ep};
 });
 if(new Set(peers.map(x=>x.ep.pid)).size!==peers.length)throw fault('CONFLICT','Expected distinct processes');
 const start=performance.now(),history=[];
 let rows,errors,streak=0,previous='';
 do{
  checkCancelled();
  rows=await Promise.all(peers.map(async({q,instance,ep})=>{
   const result=await rpc(q,'runtime','world.peers',{options:body},q.timeout,ep);
   if(result.pid!==ep.pid||endpoint(q,'runtime')?.token!==ep.token)throw fault('CONFLICT','Runtime changed for '+instance);
   return {instance,...result};
  }));
  errors=inspect(rows,opt);
  const identity=JSON.stringify(rows.map(r=>[r.peer_id,r.authority,r.transport,r.scene,r.path]));
  streak=errors.length?0:(identity===previous?streak+1:1);
  previous=identity;
  const elapsed_ms=performance.now()-start;
  history.push({elapsed_ms,streak,ids:rows.map(r=>r.peer_id),errors:errors.map(e=>[e.instance,e.code])});
  if(streak>=stable||elapsed_ms>=wait||history.length>=600)break;
  await delay(Math.min(interval,wait-elapsed_ms),undefined,{signal:abortSignal()});
 }while(true);
 const result={passed:streak>=stable,streak,required:stable,topology,tolerance,samples:history.length,elapsed_ms:history.at(-1).elapsed_ms,
  peers:rows,errors,scope:'Godot MultiplayerAPI at the requested node. ENet statistics are engine estimates for direct connections.'};
 return {...result,full_report:{...result,history}};
}
export async function run(ctx){
 const opt=plan(ctx);
 if(!opt.fresh)return observe(ctx,opt);
 const {o,execute,base}=ctx,owned=[],cleanup=[];
 if(opt.names.some(instance=>endpoint({...base,instance},'runtime')))throw fault('BUSY','Choose unused instance names. No games launched.');
 let result,error;
 try{
  for(const player of o.players){
   checkCancelled();
   const q={...base,instance:player.instance};
   const row=await execute('runtime.launch',{...base,...player,wait:true,headless:true});
   if(row.reused)throw fault('BUSY','An instance was taken. Existing runtimes have been left running.');
   const ep=endpoint(q,'runtime');
   if(ep?.pid!==row.pid)throw fault('CONFLICT','Instance changed after launch');
   owned.push({q,ep});
  }
  result=await observe(ctx,opt,owned);
 }catch(e){error=e}
 finally{
  await outsideRequest(async()=>{
   for(const {q,ep} of owned.reverse()){
    const row={instance:q.instance,pid:ep.pid};
    try{
     if(!alive(ep.pid))row.stopped=true;
     else if(endpoint(q,'runtime')?.token!==ep.token)row.error='INSTANCE_CHANGED';
     else Object.assign(row,await stop({...q,timeout:5000},'runtime'));
    }catch(e){row.error=e.errorCode||'CLEANUP_ERROR'}
    cleanup.push(row);
   }
  });
 }
 if(cleanup.some(r=>!r.stopped))throw fault('CLEANUP_ERROR','Inspect session processes. No automatic retries.',{cleanup,cause:error?.message});
 if(error){error.details={cause:error.details,cleanup};throw error}
 result.cleanup=cleanup;result.full_report.cleanup=cleanup;
 return result;
}
