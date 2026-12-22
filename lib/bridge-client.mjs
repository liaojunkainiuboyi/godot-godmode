import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import { alive, endpoint, fault, listRuntimeInstances, readJSON, roleKey, state } from './config.mjs';

import { abortSignal, checkCancelled, remaining } from './requests.mjs';

// A retry may cross a reconnect only for a read. Never replay a write on a
// replacement process, even when a user supplied an idempotency key.
const reads = new Set(['runtime.status','runtime.tree','runtime.ui_tree','runtime.logs','runtime.perf',
  'runtime.get_prop','runtime.raycast','runtime.contacts','runtime.events','runtime.profile_status','runtime.snapshots','runtime.record_status','editor.status','editor.logs','scene.tree','node.get','resource.list','signal.list']);
// Single local HTTP hop. One write for headers + body, no redirects, cookies,
// DNS lookup, decompression or connection pool shared across process epochs.
const pools=new Map();
function channel(e) {
  if(!e.keep_alive)return false;
  const key=e.port;
  const pool=pools.get(key);
  if(pool?.token===e.token)return pool.agent;
  if(pool)pool.agent.destroy();
  const agent=new http.Agent({keepAlive:true,maxFreeSockets:2,maxSockets:16,scheduling:'lifo',timeout:20000});
  pools.set(key,{agent,token:e.token});
  return agent;
}
function post(e,message,signal) {
  const agent=channel(e);
  const payload=Buffer.from(JSON.stringify(message));
  return new Promise((resolve,reject)=>{
    const request=http.request({host:'127.0.0.1',port:e.port,path:'/rpc',method:'POST',
      agent,signal,headers:{'content-type':'application/json','content-length':payload.length,
        authorization:'Bearer '+e.token,connection:agent?'keep-alive':'close'}},res=>{
      const chunks=[];
      let size=0;
      res.on('error',reject);
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>128*1024*1024)return res.destroy(new Error('Bridge response too large'));
        chunks.push(chunk);
      });
      res.on('end',()=>{
        if(res.statusCode!==200)return reject(new Error('HTTP '+res.statusCode));
        try{resolve(JSON.parse(Buffer.concat(chunks,size).toString('utf8')));}
        catch(err){reject(err);}
      });
    });
    request.on('error',reject);
    request.setNoDelay(true);
    request.end(payload);
  });
}
function cancel(e,id) {
  if(e.protocol!==2) return;
  void post(e,{jsonrpc:'2.0',id:randomUUID(),method:'bridge.cancel',params:{id}},
    AbortSignal.timeout(1500)).catch(()=>{});
}
export async function rpc(p,role,method,params={},timeout=p.timeout??30000,e=endpoint(p,role)) {
  checkCancelled();
  const safe=reads.has(method);
  const until=Date.now()+remaining(timeout);
  let last;
  for(let attempt=0;attempt<3;attempt++) {
    if(attempt) {
      if(Date.now()+40*attempt>=until) break;
      await delay(40*attempt);
      checkCancelled();
      const fresh=endpoint(p,role);
      if(!safe && (!e || fresh?.token!==e.token || e.protocol!==2 || !p.idempotency_key)) break;
      e=fresh;
    }
    if(!e) {
      last=fault('BRIDGE_UNREACHABLE',role+' bridge is offline');
      if(!safe) break;
      continue;
    }
    if(p.idempotency_key && e.protocol!==2) throw fault('UNSUPPORTED','Restart with the v2 bridge for idempotent requests');
    const id=randomUUID();
    const duration=remaining(until-Date.now());
    const signal=AbortSignal.any([AbortSignal.timeout(duration),...(abortSignal()?[abortSignal()]:[])]);
    let reply;
    try {
      reply=await post(e,{jsonrpc:'2.0',id,method,params,deadline_ms:duration,
        idempotency_key:p.idempotency_key},signal);
      if(reply.id!==id || reply.jsonrpc!=='2.0') throw new Error('Invalid RPC envelope');
    } catch(err) {
      if(signal.aborted) {
        cancel(e,id);
        checkCancelled();
        throw fault('TIMEOUT',method+' timed out after '+timeout+'ms');
      }
      last=fault('BRIDGE_UNREACHABLE',role+' bridge: '+(err.cause?.message||err.message),
        {method,pid:e.pid,may_have_run:!safe});
      if(!safe&&!p.idempotency_key) break;
      continue;
    }
    if(reply.error) throw fault(reply.error.data?.errorCode||'ENGINE_ERROR',reply.error.message,reply.error.data);
    if(reply.cached && reply.result && !Array.isArray(reply.result) && typeof reply.result==='object') reply.result.deduplicated=true;
    return reply.result;
  }
  throw last??fault('TIMEOUT',method+' deadline exceeded');
}
export async function waitReady(p, role, child, scene) {
  const until=Date.now()+p.timeout;
  let cause;
  do {
    checkCancelled();
    if(child && (child.exitCode!==null || child.signalCode)) throw fault('ENGINE_ERROR',role+' exited during startup', {exit:child.exitCode});
    const e=endpoint(p,role);
    if(e) {
      try {
        const r=await rpc(p,role,role+'.status',{},Math.min(2500,until-Date.now()),e);
        if(r.ready && r.pid===e.pid && (!scene || r.scene===scene)) return {...r,port:e.port};
        cause='Still loading';
      } catch(err) {cause=err.message;}
    }
    await delay(150);
  } while(Date.now()<until);
  throw fault('TIMEOUT',role+' not ready',cause);
}
export async function stop(p,role) {
  const key=roleKey(p,role);
  const e=endpoint(p,role);
  if(!e) throw fault('BRIDGE_UNREACHABLE',role+(p?.instance?' ('+p.instance+')':'')+' bridge is offline');
  const until=Date.now()+p.timeout;
  const launched=readJSON(state(p,key+'_launch'));
  const owned=launched?.pid===e.pid && launched.started_at===e.started_at;
  let result;
  try {
    result=await rpc(p,role,role+'.quit',{},p.timeout,e);
    if(!result.quitting || result.pid!==e.pid) throw fault('ENGINE_ERROR','Shutdown was not acknowledged');
  } catch(err) {
    // Do not terminate an unrelated editor or game on a failed request.
    if(!owned||role!=='runtime'||err.errorCode!=='TIMEOUT') throw err;
    result={pid:e.pid,quitting:false};
  }
  while(alive(e.pid) && Date.now()<until) await delay(100);
  if(!alive(e.pid)) {
    if(role==='editor') for(let i=0;i<30 && readJSON(state(p,'guard'))?.pid===e.pid;i++) await delay(100);
    if(launched?.pid===e.pid && readJSON(state(p,key+'_launch'))?.pid===e.pid) fs.rmSync(state(p,key+'_launch'),{force:true});
    return {...result,...(role==='runtime'?{instance:p?.instance||''}:{}),stopped:true,forced:false};
  }
  checkCancelled();
  if(owned && role==='runtime' && endpoint(p,role)?.token===e.token) {
    process.kill(e.pid);
    for(let i=0;i<30 && alive(e.pid);i++) await delay(100);
    if(!alive(e.pid)) {
      if(readJSON(state(p,key))?.token===e.token) fs.rmSync(state(p,key),{force:true});
      if(readJSON(state(p,key+'_launch'))?.pid===e.pid) fs.rmSync(state(p,key+'_launch'),{force:true});
      return {...result,instance:p?.instance||'',stopped:true,forced:true};
    }
  }
  throw fault('TIMEOUT',role+' did not exit within timeout');
}
export async function stopAllRuntimes(p) {
  const active=listRuntimeInstances(p);
  const results=[];
  for(const item of active) {
    results.push(await stop({...p,instance:item.instance_id||undefined},'runtime'));
  }
  return {stopped_all:true,count:results.length,instances:results};
}
