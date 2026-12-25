#!/usr/bin/env node
import {CURRENT,LEGACY,SERVER,complete,discover,isModern,validateRequest} from '../lib/mcp-protocol.mjs';
import {recipeCompletion} from '../lib/completion.mjs';
import { createInterface } from 'node:readline';
import { Resources,inlineImage } from '../lib/resources.mjs';
import { tools } from '../lib/toolbox.mjs';
import { errorResult } from '../lib/commands.mjs';
import { fault } from '../lib/config.mjs';
import { Scheduler } from '../lib/requests.mjs';
import {advisor,guideList,guideRead} from '../lib/agent-guide.mjs';
import {compact as catalog} from '../lib/discovery.mjs';
import {searchMetrics} from '../lib/discovery-support.mjs';

import {authorize,inventory,prompts,prompt} from '../lib/access.mjs';
const profile=process.env.GP_PROFILE||'full';
if(!['full','read','play'].includes(profile))throw Error('Unknown GP_PROFILE');
// Compact discovery is opt-in. The default inventory and transport remain unchanged.
const legacySelection = process.env.GP_TOOLSETS ? (await import('../lib/toolsets.mjs')).toolsets(inventory(profile), process.env.GP_TOOLSETS) : null;
const mode=process.env.GP_DISCOVERY||'full';
if(!['search','full'].includes(mode))throw Error('Use GP_DISCOVERY=full or search');
const visible=inventory(profile);
const compact=mode==='search'?catalog(profile):null;
const {hint,suggest}=advisor(mode,profile,visible);
const versions=LEGACY;
const fixedSelection=legacySelection?.list().slice(1);
const scheduler = new Scheduler();
const calls = new Map();
const lines = createInterface({input:process.stdin,crlfDelay:Infinity});
let closed=false;
let catalogJSON, expiresAt=0;
function sendFrame(data) {
  if (!closed && !process.stdout.write(data+'\n')) lines.pause();
}
function send(obj) { sendFrame(JSON.stringify(obj)); }
process.stdout.on('drain',()=>{if(!closed)lines.resume();});
const fail=(id,code,message,data)=>send({jsonrpc:'2.0',id,error:{code,message,...(data?{data}:{})}});
const resources=new Resources(send);
let negotiated=null;
let sessionMetrics=searchMetrics();

async function handle(line) {
  let msg;
  try {msg=JSON.parse(line);} catch {return fail(null,-32700,'Parse error');}
  if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string') return fail(msg?.id??null,-32600,'Invalid request');
  const {id,method,params={}}=msg;
  if(id===undefined) {
    if(method==='notifications/cancelled') {
      const c=calls.get(params?.requestId);
      if(c) {
        c.discard=true;
        c.abort(fault('CANCELLED','Client cancelled this request'));
      }
    }
    return;
  }
  if(typeof id!=='string'&&!Number.isSafeInteger(id)) return fail(null,-32600,'Invalid request id');
  if(!params || typeof params!=='object'||Array.isArray(params)) return fail(id,-32602,'Expected object parameters');
  if(calls.has(id)) return fail(id,-32600,'Duplicate active request id');
  const modern=isModern(method,params);
  const selection=modern?null:legacySelection;
  const view=()=>selection?.list()??fixedSelection??visible;
  const version=modern?CURRENT:(negotiated??versions[0]);
  const controller = new AbortController();
  calls.set(id,controller);
  try {
    if(modern)validateRequest(method,params);
    else if(!negotiated&&!['initialize','ping'].includes(method))return fail(id,-32602,'Include per-request metadata or initialize a legacy client');
    let result, changed = false;
    switch(method) {
      case 'server/discover':result=discover(profile==='full',false,hint(view()));break;
      case 'completion/complete':if(profile!=='full')return fail(id,-32601,'Unavailable');result=recipeCompletion(params);break;
      case 'initialize':
        catalogJSON=undefined;
        sessionMetrics=searchMetrics();
        negotiated=versions.includes(params.protocolVersion)?params.protocolVersion:versions.at(-1);
        result={protocolVersion:negotiated,capabilities:{tools:{listChanged:!!selection},...(profile==='full'?{resources:{subscribe:true,listChanged:true},completions:{}}:{resources:{listChanged:!!selection}}),prompts:{listChanged:false}},
          serverInfo:SERVER,instructions:hint(view())};
        break;
      case 'ping':result={};break;
      case 'tools/list':
        // A fixed legacy inventory is immutable for the worker lifetime.
        // Retain its serialization in this process only. Never reuse tool
        // results, profiles from another worker or per-request envelopes.
        if (!modern && !selection && Object.keys(params).length===0) {
          const now=performance.now();
          if (catalogJSON===undefined || now>=expiresAt) {
            catalogJSON=JSON.stringify({tools:compact?.specs ?? visible});
            expiresAt=now+60000;
          }
          if (!controller.discard) sendFrame('{"jsonrpc":"2.0","id":'+JSON.stringify(id)+',"result":'+catalogJSON+'}');
          return;
        }
        result={tools:compact?.specs ?? view()};
        break;
      case 'prompts/list':result={prompts:profile==='full'?prompts:[]};break;
      case 'prompts/get':if(profile!=='full')return fail(id,-32602,'Unavailable');result=prompt(params);break;
      case 'resources/list':case 'resources/templates/list':case 'resources/read':
      case 'resources/subscribe':case 'resources/unsubscribe':
        if(method==='resources/read'&&typeof params.uri==='string'&&params.uri.startsWith('godot://guide/')){
          result=guideRead(params.uri,view());
          if(!result)return fail(id,-32602,'Unknown guide');
          break;
        }
        if(profile!=='full'){
          if(method==='resources/list')result={resources:guideList(view())};
          else if(method==='resources/templates/list')result={resourceTemplates:[]};
          else return fail(id,-32601,'Unavailable');
          break;
        }
        if(modern){
          if(method==='resources/subscribe'||method==='resources/unsubscribe')return fail(id,-32601,'Legacy subscription method');
          // Resolve only an explicitly configured project. Modern listing is
          // independent of calls made on this or any previous connection.
          const scoped=new Resources(()=>{});
          try{result=await scoped.handle(method,params)}finally{scoped.close()}
        }else result=await resources.handle(method,params);
        if(method==='resources/list'&&params.cursor==null)result.resources.push(...guideList(view()));
        break;
      case 'tools/call':{
        let args=params.arguments??{},name=params.name;
        const metrics=modern?searchMetrics('request'):sessionMetrics;
        if(typeof args!=='object'||Array.isArray(args)) return fail(id,-32602,'Invalid tool arguments');
        if(compact){
          let found;
          try{found=compact.resolve(name,args,metrics)}catch(e){return fail(id,-32602,e.message)}
          if(found.answer){
            result={content:[{type:'text',text:JSON.stringify(found.answer)}],isError:false};
            if(version>='2025-06-18')result.structuredContent=found.answer;
            break;
          }
          ({args,name}=found);
        }
        if(selection && name===selection.manager){
          let value;
          try{ value=selection.change(args); changed=value.changed; if(changed)sessionMetrics=searchMetrics(); }
          catch(err){ value=errorResult(err); }
          result={content:[{type:'text',text:JSON.stringify(value)}],isError:!value.ok};
          if(version>='2025-06-18') result.structuredContent=value;
          break;
        }
        const tool=tools.get(name);
        if(!tool || (selection&&!selection.allowed(name)) || (modern&&fixedSelection&&!fixedSelection.some(t=>t.name===name)))return fail(id,-32602,'Unknown or disabled tool');
        const route=tool.route(args);
        if(!route || typeof route!=='string')return fail(id,-32602,'Invalid operation');
        let value;
        try {
          authorize(profile,route,args);
          const progressToken=params._meta?.progressToken;
          const report=typeof progressToken==='string'||Number.isSafeInteger(progressToken);
          const progress=(n,message)=>{
            if(report&&!controller.signal.aborted&&!controller.discard)
              send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken,progress:n,total:2,message}});
          };
          value=await scheduler.submit(route,tool.scope??args,controller,async()=>{
            progress(1,'Running '+route);
            const response=await tool.run(args,route==='project.catalog'?{profile,specs:selection?.list()??fixedSelection,metrics}:undefined);
            progress(2,'Finished '+route);
            return {ok:true,...response};
          });
          if(profile==='full'&&!modern)resources.remember(tool.scope??args,route);
        } catch(err) {value=errorResult(err);}
        value=suggest(route,value,view());
        const image=inlineImage(route,args,value);
        result={content:[{type:'text',text:JSON.stringify(value)},...(image?[image]:[])],isError:!value.ok};
        if(version>='2025-06-18') result.structuredContent=value;
        break;
      }
      default:return fail(id,-32601,'Method not found');
    }
    if(!controller.discard)send({jsonrpc:'2.0',id,result:modern?complete(result,method):result});
    if(changed){
      send({jsonrpc:'2.0',method:'notifications/tools/list_changed'});
      send({jsonrpc:'2.0',method:'notifications/resources/list_changed'});
    }
  } catch(err) {
    if(!controller.discard)fail(id,modern&&err.rpcCode===-32002?-32602:err.rpcCode??-32603,err.message,err.data);
  } finally {calls.delete(id);}
}

// Do not await the previous line. Each reply carries the original JSON-RPC ID.
lines.on('line',line=>{if(line.trim())void handle(line);});
function close() {
  if(closed)return;
  closed=true;
  resources.close();
  for(const c of calls.values())c.abort(fault('CANCELLED','MCP client disconnected'));
  lines.close();
}
lines.on('close',close);
process.stdout.on('error',close);
