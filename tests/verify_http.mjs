import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {fixture,removeFixture,report} from './testkit.mjs';
import {root} from '../lib/config.mjs';

const project=fixture('extends Node\n');
for(const file of ['.env.json','.local.cfg','other-credentials.json','export_credentials.cfg','SECRETS.ini'])fs.writeFileSync(path.join(project,file),'{"example":"marker_123456"}');
const results=[];
const proof=(label,value)=>{assert(value,label);results.push(label)};
try{
 for(const profile of ['read','play']){
  const key=randomBytes(32).toString('hex');
  const portable=process.env.GP_TEST_HOST;
  const child=spawn(portable||process.execPath,[portable?'http':path.join(root,'bin','godot-pipeline-http.mjs'),'--profile',profile,'--project-path',project],{env:{...process.env,GP_HTTP_BEARER:key,GP_EXIT_ON_STDIN_CLOSE:'1'},stdio:['pipe','pipe','inherit'],windowsHide:true});
  const done=once(child,'exit');
  try{
   const info=JSON.parse((await once(createInterface({input:child.stdout}),'line'))[0]);
   const url=info.url,headers={authorization:'Bearer '+key,'content-type':'application/json',accept:'application/json, text/event-stream'};
   let id=0;
   const post=(method,params={},h={},data)=>fetch(url,{method:'POST',headers:{...headers,...h},body:data??JSON.stringify({jsonrpc:'2.0',method,id:++id,params}),signal:AbortSignal.timeout(10000)});
   const init={protocolVersion:'2025-11-25',clientInfo:{name:'test',version:'1'},capabilities:{}};
   proof('loopback '+profile,url.startsWith('http://127.0.0.1:')&&info.profile===profile&&!JSON.stringify(info).includes(key));
   proof('credential '+profile,(await post('initialize',init,{authorization:'Bearer invalid'})).status===401);
   proof('origin '+profile,(await post('initialize',init,{origin:'https://invalid.example'})).status===403);
   proof('media '+profile,(await post('initialize',init,{accept:'text/plain'})).status===406);
   const res=await post('initialize',init);
   headers['mcp-session-id']=res.headers.get('mcp-session-id');
   headers['mcp-protocol-version']=init.protocolVersion;
   const welcome=(await res.json()).result;
   proof('handshake '+profile,res.ok&&headers['mcp-session-id']?.length>=40&&welcome.protocolVersion===init.protocolVersion);
   proof('R4 HTTP instructions '+profile,welcome.instructions.includes('godot_project')&&welcome.capabilities.resources);
   const chapters=(await (await post('resources/list')).json()).result.resources;
   const help=async uri=>(await post('resources/read',{uri})).json();
   const guide=(await help('godot://guide/capabilities')).result.contents[0].text;
   proof('R4 scoped HTTP guide '+profile,chapters.length>0&&guide.includes('runtime.status')&&!guide.includes('runtime.set_prop'));
   proof('R4 rejects unrelated resources '+profile,(await help('file:///unknown')).error.code===-32602);
   proof('notification '+profile,(await post('',{},{},JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}))).status===202);
   const call=async(op,args={},tool='project')=>(await post('tools/call',{name:'godot_'+tool,arguments:{op,...args}})).json();
   const specs=(await (await post('tools/list')).json()).result.tools;
   proof('scope '+profile,!specs.some(t=>t.name.includes('eval'))&&!specs.find(t=>t.name==='godot_project').inputSchema.properties.op.enum.includes('batch')&&specs.find(t=>t.name==='godot_runtime_input').inputSchema.properties.op.enum.includes('input')===(profile==='play'));
   proof('index '+profile,(await call('index')).result.structuredContent.summary.nodes===1);
   proof('no engine process in restricted graph '+profile,(await call('analyze',{options:{engine_dependencies:true}})).error.code===-32602);
   proof('private data excluded '+profile,(await call('search',{options:{query:'marker_123456'}})).result.structuredContent.count===0);
   proof('deny edit '+profile,(await call('batch',{options:{apply:true,edits:[]}})).error.code===-32602);
   proof('deny arbitrary report '+profile,(await call('index',{report_path:path.join(project,'report.json')})).error.code===-32602);
   proof('deny external project '+profile,(await call('index',{project_path:path.dirname(project)})).error.code===-32602);
   proof('forbid executable override '+profile,(await call('index',{godot:'/nowhere'})).error.code===-32602);
   proof('disallow get '+profile,(await fetch(url,{method:'GET',headers})).status===405);
   proof('cleanup '+profile,(await fetch(url,{method:'DELETE',headers})).status===204&&(await post('ping')).status===404);
  }finally{child.stdin.end();await done}
 }
 report('http',{ok:true,checks:results});
 console.log('HTTP verified',results.length);
}finally{removeFixture(project)}
