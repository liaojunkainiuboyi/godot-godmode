#!/usr/bin/env node
// One project per listener. No URL credentials, remote bindings, eval or
// client-controlled output paths. MCP Streamable HTTP in JSON-only mode.
import {LEGACY,CURRENT,SERVER,complete,discover,isModern,validateRequest} from '../lib/mcp-protocol.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {authorize,inventory} from '../lib/access.mjs';
import {Scheduler} from '../lib/requests.mjs';
import {tools} from '../lib/toolbox.mjs';
import {errorResult} from '../lib/commands.mjs';
import {advisor,guideList,guideRead} from '../lib/agent-guide.mjs';
import {compact as catalog} from '../lib/discovery.mjs';
import {searchMetrics} from '../lib/discovery-support.mjs';

const options=Object.create(null);
for(let i=2;i<process.argv.length;i+=2){
 const opt=process.argv[i],v=process.argv[i+1];
 if(!['--project-path','--port','--profile'].includes(opt)||!v||opt in options)throw Error('Expected --project-path <dir> [--port N] [--profile read|play]');
 options[opt]=v;
}
const project=fs.realpathSync(options['--project-path']??'.');
if(!fs.statSync(path.join(project,'project.godot'),{throwIfNoEntry:false})?.isFile())throw Error('Bind one Godot project');
const key=process.env.GP_HTTP_BEARER;
if(!key||!/^[-._~+/a-zA-Z0-9=]{32,512}$/.test(key))throw Error('Set GP_HTTP_BEARER to a per-launch random secret (32+ characters)');
const auth=Buffer.from('Bearer '+key);
delete process.env.GP_HTTP_BEARER;
const profile=options['--profile']||'read';
const mode=process.env.GP_DISCOVERY||'full';
if(!['search','full'].includes(mode))throw Error('Use GP_DISCOVERY=full or search');
const visible=inventory(profile);
const compact=mode==='search'?catalog(profile):null;
const {hint,suggest}=advisor(mode,profile,visible);
if(!['read','play'].includes(profile))throw Error('HTTP profile must be read or play');
const port=Number(options['--port']??0),addr='127.0.0.1';
if(!Number.isInteger(port)||port<0||port>65535)throw Error('Invalid port');
const sessions=new Map(),scheduler=new Scheduler(),versions=LEGACY.slice(1);
const maxBytes=2*1024*1024;
function dispose(id){
 const s=sessions.get(id);
 for(const c of s?.requests.values()||[])c.abort();
 sessions.delete(id);
}
const clock=setInterval(()=>{for(const [id,s] of sessions)if(Date.now()-s.last>15*60000&&!s.requests.size)dispose(id)},30000).unref();
async function serve(req,res){
 const end=(status,obj)=>{if(!res.writableEnded&&!res.destroyed){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(obj?JSON.stringify(obj):undefined)}};
 const host=addr+':'+server.address().port;
 if(req.headers.host!==host||req.socket.remoteAddress!==addr||req.headers.origin!==undefined&&req.headers.origin!=='http://'+host)return end(403);
 if(req.url!=='/mcp')return end(404);
 const supplied=Buffer.from(req.headers.authorization??'');
 if(supplied.length!==auth.length||!timingSafeEqual(supplied,auth)){
  res.setHeader('www-authenticate','Bearer realm="godot-pipeline"');
  return end(401);
 }
 const sid=req.headers['mcp-session-id'];
 let session=sessions.get(sid);
 if(req.method==='DELETE'){
  if(!session)return end(404);
  dispose(sid);return end(204);
 }
 if(req.method!=='POST'){res.setHeader('allow','POST, DELETE');return end(405)}
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return end(415);
 const accept=req.headers.accept??'';
 if(!accept.includes('application/json')||!accept.includes('text/event-stream'))return end(406);
 if(+req.headers['content-length']>maxBytes)return end(413);
 let size=0;
 const chunks=[];
 for await(const chunk of req){
  size+=chunk.length;
  if(size>maxBytes)return end(413);
  chunks.push(chunk);
 }
 let msg;
 try{msg=JSON.parse(Buffer.concat(chunks,size).toString())}catch{return end(400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
 const id=msg?.id;
 const modern=isModern(msg?.method,msg?.params,req.headers);
 const fail=(code,message,status=200,data)=>end(status,{jsonrpc:'2.0',id:id??null,error:{code,message,...(data?{data}:{})}});
 const ok=result=>end(200,{jsonrpc:'2.0',id,result:modern?complete(result,msg.method):result});
 if(msg?.jsonrpc!=='2.0'||typeof msg.method!=='string'||id!==undefined&&!(typeof id==='string'||Number.isSafeInteger(id)))return fail(-32600,'Invalid request',400);
 const params=msg.params??{};
 if(typeof params!=='object'||Array.isArray(params))return fail(-32602,'Expected object params');
 if(modern){
  try{validateRequest(msg.method,params,req.headers)}
  catch(e){return fail(e.rpcCode,e.message,e.rpcCode===-32601?404:400,e.data)}
  if(id===undefined)return end(202);
  if(msg.method==='server/discover')return ok(discover(false,true,hint(visible)));
  // Never associate an HTTP request's id or cancellation with a legacy
  // session or a simultaneous, unrelated stateless request.
  session={version:CURRENT,requests:new Map(),metrics:searchMetrics('request')};
 }
 if(msg.method==='initialize'){
  if(id===undefined||sid)return fail(-32600,'Invalid initialization',400);
  if(sessions.size>=32)return end(429);
  const uid=randomBytes(24).toString('hex');
  const version=versions.includes(params.protocolVersion)?params.protocolVersion:versions.at(-1);
  sessions.set(uid,{version,requests:new Map(),last:Date.now(),metrics:searchMetrics()});
  res.setHeader('MCP-Session-Id',uid);
  return ok({protocolVersion:version,capabilities:{tools:{listChanged:false},resources:{}},serverInfo:SERVER,instructions:hint(visible)});
 }
 if(!modern&&!sid)return end(400);
 if(!session)return end(404);
 if(req.headers['mcp-protocol-version']&&req.headers['mcp-protocol-version']!==session.version)return end(400);
 session.last=Date.now();
 if(id===undefined){
  if(msg.method==='notifications/cancelled')session.requests.get(params.requestId)?.abort();
  return end(202);
 }
 if(session.requests.has(id))return fail(-32600,'Duplicate active request id');
 if(msg.method==='ping')return ok({});
 if(msg.method==='tools/list')return ok({tools:compact?.specs??inventory(profile)});
 if(msg.method==='resources/list')return ok({resources:guideList(visible)});
 if(msg.method==='resources/templates/list')return ok({resourceTemplates:[]});
 if(msg.method==='resources/read'){
  const doc=typeof params.uri==='string'&&guideRead(params.uri,visible);
  return doc?ok(doc):fail(-32602,'Unknown guide');
 }
 if(msg.method!=='tools/call')return fail(-32601,'Unknown method',modern?404:200);
 let name=params.name,args=params.arguments??{};
 if(compact){
  let found;
  try{found=compact.resolve(name,args,session.metrics)}catch(e){return fail(-32602,e.message)}
  if(found.answer){
   const result={content:[{type:'text',text:JSON.stringify(found.answer)}],isError:false};
   if(session.version>='2025-06-18')result.structuredContent=found.answer;
   return ok(result);
  }
  ({name,args}=found);
 }
 const tool=tools.get(name);
 if(!tool||!args||typeof args!=='object'||Array.isArray(args))return fail(-32602,'Invalid tool call');
 if(args.project_path!==undefined&&(typeof args.project_path!=='string'||path.relative(project,path.resolve(args.project_path))!==''))return fail(-32602,'Project mismatch');
 if(args.timeout!==undefined&&(!Number.isSafeInteger(args.timeout)||args.timeout<1||args.timeout>120000))return fail(-32602,'Timeout out of range');
 const route=tool.route(args);
 try{authorize(profile,route,args)}catch{return fail(-32602,'Operation not permitted')}
 const c=new AbortController();
 session.requests.set(id,c);
 res.on('close',()=>{if(!res.writableEnded)c.abort()});
 try{
  const scoped={...args,project_path:project};
  let value;
  try{value=await scheduler.submit(route,scoped,c,async()=>({ok:true,...await tool.run(scoped,route==='project.catalog'?{profile,metrics:session.metrics}:undefined)}))}
  catch(e){value=errorResult(e)}
  value=suggest(route,value,visible);
  const result={content:[{type:'text',text:JSON.stringify(value)}],isError:!value.ok};
  if(session.version>='2025-06-18')result.structuredContent=value;
  ok(result);
 }finally{session.requests.delete(id)}
}
const server=http.createServer({requestTimeout:15000,headersTimeout:8000,maxHeaderSize:16384},(req,res)=>serve(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end()}));
server.maxConnections=64;
server.listen(port,addr);
await once(server,'listening');
console.log(JSON.stringify({url:'http://'+addr+':'+server.address().port+'/mcp',profile,project}));
function shutdown(){
 clearInterval(clock);
 for(const id of sessions.keys())dispose(id);
 server.close();server.closeAllConnections();process.stdin.pause();
}
for(const event of ['SIGINT','SIGTERM'])process.once(event,shutdown);
if(process.env.GP_EXIT_ON_STDIN_CLOSE==='1'){process.stdin.once('end',shutdown);process.stdin.resume()}
