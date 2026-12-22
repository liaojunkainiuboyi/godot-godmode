// Test a clean stdio request before initialize, a simultaneous legacy
// session, a real launched instance, the HTTP host and the editor itself.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {Client,report,fixture,removeFixture,stopOwned} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {root,endpoint,install} from '../lib/config.mjs';
const ver='2026-07-28',ns='io.modelcontextprotocol/';
const meta=(v=ver)=>({[ns+'protocolVersion']:v,[ns+'clientCapabilities']:{},[ns+'clientInfo']:{name:'interop',version:'1'}});
const record={ok:false,version:ver,checks:[]};
const proof=(name,b)=>{assert(b,name);record.checks.push(name)};
const project=fixture('extends Node\nvar marker := 52\n');
const p={project_path:project},key=randomBytes(32).toString('hex');
const watched=new Map();
const client=new Client(project,{GODOT_PROJECT_PATH:project,GP_PROFILE:'full',GP_TOOLSETS:''});
const call=(method,args={},v=ver)=>client.request(method,{_meta:meta(v),...args});
const expected=code=>e=>e.code===code;
const test=(r,name='godot-pipeline')=>r.resultType==='complete'&&r._meta[ns+'serverInfo'].name===name&&r._meta[ns+'serverInfo'].version==='3.1.0';
const run=async(endpointUrl,editor)=>{
 const label=editor?'editor':'http';
 const headers={Authorization:'Bearer '+key,'content-type':'application/json',Accept:'application/json, text/event-stream'};
 const send=async(method,params={},overrides={},v=ver,id=1)=>{
  const arg=params.name??params.uri;
  const h={...headers,'Mcp-Method':method,'MCP-Protocol-Version':v,...(arg?{'Mcp-Name':arg}:{}),...overrides};
  for(const key in h)if(h[key]===false)delete h[key];
  const res=await fetch(endpointUrl,{method:'POST',headers:h,body:JSON.stringify({jsonrpc:'2.0',method,id,params:{_meta:meta(v),...params}}),signal:AbortSignal.timeout(18000)});
  const text=await res.text();
  assert(!text.includes(key));assert(!res.headers.has('mcp-session-id'));
  const d=JSON.parse(text);assert.equal(d.id,id);
  return {...d,status:res.status};
 };
 const d=await send('server/discover');
 proof(label+' no session, discovery',d.status===200&&test(d.result,editor?'godot-pipeline-editor':'godot-pipeline')&&d.result.supportedVersions[0]===ver&&d.result.cacheScope==='private');
 const list=await send('tools/list');
 proof(label+' fresh tools',list.result.tools.length>0&&list.result.ttlMs>0);
 const params=editor?{name:'godot_state',arguments:{}}:{name:'godot_project',arguments:{op:'index'}};
 const q=await Promise.all([send('tools/call',params),send('tools/call',params,{'Mcp-Name':'=?base64?'+Buffer.from(params.name).toString('base64')+'?='})]);
 proof(label+' independent IDs, ordered header checks and encoded name',q.every(x=>x.status===200&&x.result.structuredContent.ok&&x.result.resultType==='complete'));
 for(const extra of [{'Mcp-Method':'tools/list'},{'Mcp-Name':'unrelated'},{'Mcp-Name':false},{'MCP-Protocol-Version':'2025-11-25'},{'Mcp-Method':false},{'MCP-Protocol-Version':false}]){
  const fail=await send('tools/call',params,extra);
  assert.equal(fail.status,400);assert.equal(fail.error.code,-32020);
 }
 proof(label+' rejected six invalid mirrors',true);
 const wrong=await send('server/discover',{},{},'2099-01-01');
 proof(label+' unsupported version',wrong.status===400&&wrong.error.code===-32022&&wrong.error.data.supported.includes(ver));
 const omitted=await send('server/discover',{_meta:{[ns+'protocolVersion']:ver}});
 proof(label+' missing capabilities',omitted.status===400&&omitted.error.code===-32602);
 const unknown=await send('unknown/feature');
 proof(label+' unknown method',unknown.status===404&&unknown.error.code===-32601);
 if(editor){
  const resources=await send('resources/list');
  const uri=resources.result.resources[0].uri;
  proof('direct resource header',!!(await send('resources/read',{uri})).result.contents[0].text);
  const outside=await send('resources/read',{uri:'file:///outside'});
  proof('new revision resource error',outside.error.code===-32602);
  const prompt=(await send('prompts/list')).result.prompts[0].name;
  proof('direct prompt header',!!(await send('prompts/get',{name:prompt,arguments:{target:'Cam'}})).result.messages.length);
 } else {
  const denied=await send('tools/call',{name:'godot_project',arguments:{op:'batch',options:{apply:true}}});
  proof('HTTP profile remains read-only',denied.error.code===-32602);
 }
};
try{
 install(p);
 await assert.rejects(client.request('server/discover'),expected(-32602));
 await assert.rejects(client.request('tools/list'),expected(-32602));
 await assert.rejects(call('ping',{},'2100-01-01'),e=>e.code===-32022&&e.data.requested==='2100-01-01');
 const first=await call('tools/list');
 proof('stdio inline call, no handshake',test(first)&&first.tools.length===23);
 const discovery=await call('server/discover');
 proof('stdio discover',test(discovery)&&discovery.supportedVersions.includes(ver)&&discovery.capabilities.completions&&discovery.capabilities.resources);
 await assert.rejects(call('resources/read',{uri:'godot://unknown'}),expected(-32602));
 const uri=(await call('resources/list')).resources.find(v=>v.uri.endsWith('/project')).uri;
 proof('explicit configured project',JSON.parse((await call('resources/read',{uri})).contents[0].text).project_path===project);
 const prompt=(await call('prompts/list')).prompts[0];
 const completion=await call('completion/complete',{ref:{type:'ref/prompt',name:prompt.name},argument:{name:'path',value:'res://sc'}});
 proof('path completion',completion.completion.total>0&&completion.completion.values.every(s=>s.startsWith('res://sc')));
 await client.init('2025-11-25');
 const start=await client.runtime('real','launch',{headless:true,wait:true,start_paused:true,timeout:45000});
 assert(!start.reused);watched.set('real',start.pid);
 const args={name:'godot_runtime_inspect',arguments:{...p,instance:'real',op:'get_prop',path:'/root/Main',prop:'marker'}};
 const reply=await call('tools/call',{...args,_meta:{...meta(),progressToken:0}});
 proof('live modern read after legacy launch',test(reply)&&reply.structuredContent.value===52);
 const events=client.notifications.filter(x=>x.method==='notifications/progress'&&x.params.progressToken===0);
 proof('ordered progress',events.length===2&&events[0].params.progress<events[1].params.progress);
 await assert.rejects(call('tools/call',args,'2099-01-01'),expected(-32022));
 await assert.rejects(call('tools/call',{...args,_meta:{[ns+'protocolVersion']:ver}}),expected(-32602));
 proof('legacy frame stays legacy',(await client.request('tools/call',args)).resultType===undefined);
 const stop=await client.runtime('real','stop');
 assert(stop.stopped&&!stop.forced);watched.clear();
 const host=process.env.GP_TEST_HOST;
 const proc=spawn(host||process.execPath,[host?'http':path.join(root,'bin','godot-pipeline-http.mjs'),'--project-path',project,'--profile','read'],{stdio:['pipe','pipe','inherit'],windowsHide:true,env:{...process.env,GP_EXIT_ON_STDIN_CLOSE:'1',GP_HTTP_BEARER:key}});
 const ended=once(proc,'exit');
 try {
  const info=JSON.parse((await once(createInterface({input:proc.stdout}),'line'))[0]);
  await run(info.url,false);
 }finally{proc.stdin.end();assert.equal((await ended)[0],0)}
 const ep={...p,timeout:85000};
 process.env.GP_EMBEDDED_MCP='studio';process.env.GP_EMBEDDED_BEARER=key;
 let editor;
 try{
  editor=await execute('editor.launch',{...ep,lsp_port:17489,dap_port:17490,wait:true});
  assert(!editor.reused);
  const info=endpoint(ep,'editor');
  assert.equal(editor.pid,info.pid);
  await run('http://127.0.0.1:'+info.port+'/mcp',true);
 }finally{
  delete process.env.GP_EMBEDDED_MCP;delete process.env.GP_EMBEDDED_BEARER;
  if(editor&&!editor.reused&&endpoint(ep,'editor')?.pid===editor.pid)assert((await execute('editor.quit',ep)).stopped);
 }
 const log=fs.readFileSync(path.join(project,'.godot','godot_pipeline_editor.log'),'utf8');
 assert(!log.includes('SCRIPT ERROR:'));
 record.ok=true;
}catch(e){record.error=e.stack;record.project=project;process.exitCode=1}
finally{
 await stopOwned(project,watched);await client.close();
 report('modern',record);console.log(JSON.stringify(record));
 if(record.ok)removeFixture(project);
}
