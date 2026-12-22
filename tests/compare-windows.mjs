// Controlled native Windows comparison on freshly generated test fixtures.
// Usage: node compare-windows.mjs <godot.exe> <local-host.exe> <sunerpy.exe> <AB|BA> <pairs> <output.json>
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const [godot,host,peer,order,count,output]=process.argv.slice(2);
const pairs=Number(count);
const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
assert(process.platform==='win32'&&['AB','BA'].includes(order)&&Number.isSafeInteger(pairs)&&pairs>=1&&pairs<=30);
for(const file of [godot,host,peer])assert(path.isAbsolute(file)&&fs.statSync(file).isFile());
assert(path.isAbsolute(output)&&!fs.existsSync(output));
// Run only in a disposable neutral workspace, never inside the game.
for(const base of [process.cwd(),path.dirname(output)]){
 for(let dir=fs.realpathSync(base);;dir=path.dirname(dir)){
  assert(!fs.existsSync(path.join(dir,'project.godot')),'Use a neutral workspace');
  if(dir===path.dirname(dir))break;
 }
}
assert(path.extname(output).toLowerCase()==='.json');
const work=fs.mkdtempSync(path.join(process.cwd(),'pair-'));
const settings=path.join(work,'settings.toml');
fs.writeFileSync(settings,'transport = "stdio"\ngodot_binary = '+JSON.stringify(godot.replaceAll('\\','/'))+'\n');
const start=new Date().toISOString();
const runtime=execFileSync(godot,['--version'],{encoding:'utf8',windowsHide:true,timeout:20000}).trim();
const envFor=which=>{
 const home=path.join(work,which+'-profile');
 const env={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,ComSpec:process.env.ComSpec,
   PROCESSOR_ARCHITECTURE:process.env.PROCESSOR_ARCHITECTURE,NUMBER_OF_PROCESSORS:process.env.NUMBER_OF_PROCESSORS,
   PATH:[path.dirname(process.execPath),path.join(process.env.SystemRoot,'System32'),process.env.SystemRoot].join(';'),
   TEMP:path.join(home,'temp'),USERPROFILE:home,HOME:home,APPDATA:path.join(home,'roaming'),LOCALAPPDATA:path.join(home,'local'),
   GODOT_BIN:godot,GODOT_SILENCE_ROOT_WARNING:'1',GP_HOST_STATS:'1'};
 env.TMP=env.TEMP;
 for(const dir of [home,env.TEMP,env.APPDATA,env.LOCALAPPDATA])fs.mkdirSync(dir,{recursive:true});
 return env;
};
const hostLog=[];
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
const config=['config_version=5','[application]','config/name="Neutral"','run/main_scene="res://main.tscn"','run/max_fps=30',
 '[physics]','common/physics_ticks_per_second=60','[rendering]','renderer/rendering_method="gl_compatibility"',''].join('\n');
const main=['[gd_scene format=3]','[ext_resource type="Script" path="res://main.gd" id="1"]',
 '[node name="Main" type="Node"]','script = ExtResource("1")',''].join('\n');
const gd=['extends Node','var ticks := 0','func _physics_process(_delta):','    ticks += 1',''].join('\n');
function fixture(dir){
 fs.mkdirSync(dir,{recursive:true});
 for(const [n,v]of Object.entries({'project.godot':config,'main.tscn':main,'main.gd':gd}))fs.writeFileSync(dir+'/'+n,v);
}
function server(bin,args){
 const c=spawn(bin,args,{windowsHide:true,cwd:work,env:envFor(bin===host?'A':'B'),stdio:['pipe','pipe','pipe']});
 createInterface({input:c.stderr}).on('line',line=>{if(/^GP_HOST_READS=/.test(line))hostLog.push(line);else if(/error/i.test(line))console.error(line.slice(0,250))});
 const exit=once(c,'exit');
 let n=0;
 const pending=new Map();
 createInterface({input:c.stdout}).on('line',s=>{
   const m=JSON.parse(s);
   const cb=pending.get(m.id);
   if(cb){pending.delete(m.id);cb(m);}
 });
 const send=(method,params={},id)=>c.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
 const request=(method,params={})=>new Promise((resolve,reject)=>{
   const id=++n;
   const start=performance.now();
   const timer=setTimeout(()=>reject(Error(method+' timeout')),50000);
   pending.set(id,m=>{clearTimeout(timer);if(m.error)return reject(Error(JSON.stringify(m.error)));resolve({...m.result,ms:+(performance.now()-start).toFixed(2)});});
   exit.then(()=>{if(pending.delete(id)){clearTimeout(timer);reject(Error('closed '+method));}});
   send(method,params,id);
 });
 const call=async(name,params={})=>{
   const res=await request('tools/call',{name,arguments:params});
   let data=res.structuredContent;
   if(!data)try{data=JSON.parse(res.content[0].text);}catch{data=res.content;}
   if(res.isError)throw Error(name+' failure '+JSON.stringify(data).slice(0,2000));
   return {ms:res.ms,data};
 };
 const init=async()=>{
   const result=await request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'neutral-lab',version:'1'}});
   console.log('INIT '+JSON.stringify({version:result.protocolVersion,server:result.serverInfo}));
   assert.equal(result.protocolVersion,'2025-11-25');
   assert.equal(result.serverInfo.version,bin===host?'3.1.0':'0.8.0','Use the compared versions and verify both packages first');
   send('notifications/initialized');
   return (await request('tools/list')).tools;
 };
 return {call,request,init,close:async()=>{c.stdin.end();await exit;}};
}
const sun=dir=>server(peer,['serve','--config',settings,'--project',dir,'--profile','full']);
const medianValue=list=>list.slice().sort((a,b)=>a-b)[Math.floor(list.length/2)];
async function compare(ours){
 const dir=path.join(work,ours?'local':'external');fixture(dir);
 const client=ours?server(host,[]):sun(dir);
 const row={name:ours?'godot-pipeline 3.1.0':'sunerpy/godot-mcp 0.8.0',checks:[],idle:[],overlap:[],clean:[]};
 const sessions=[];
 const launch=async name=>{
   const res=ours?await client.call('godot_runtime_launch',{project_path:dir,instance:name,wait:true,headless:true,timeout:40000}):
     await client.call('project.run.start',{display:'headless',idempotencyId:randomUUID()});
   const id=ours?res.data.instance:JSON.stringify(res).match(/run_[0-9a-f]{32}/)?.[0];
   if(!id)throw Error('Missing session ID');
   sessions.push(id);
   return id;
 };
 const step=(id,n,key=randomUUID())=>ours?
   client.call('godot_runtime_time',{project_path:dir,instance:id,op:'step',kind:'physics',frames:n,idempotency_key:key}):
   client.call('runtime.frames.step',{session:id,idempotencyId:key,frames:n});
 const ticks=async id=>{
   const res=ours?await client.call('godot_runtime_inspect',{project_path:dir,instance:id,op:'get_prop',path:'/root/Main',prop:'ticks'}):
     await client.call('runtime.properties.get',{session:id,node:'/root/Main',properties:['ticks']});
   return {ms:res.ms,ticks:ours?res.data.value:res.data.properties.ticks.value};
 };
 try{
   await client.init();
   const a=await launch('alpha');
   await step(a,1);
   const b=await launch('beta');
   await step(b,1);
   const stationary=(await ticks(b)).ticks;
   for(const n of [1,5,10]){
     const start=await ticks(a);
     const key=randomUUID();
     const x=await step(a,n,key);
     const end=await ticks(a);
     const duplicate=await step(a,n,key);
     const final=await ticks(a);
     row.checks.push({n,advanced:end.ticks-start.ticks,paused:x.data.paused,duplicate_delta:final.ticks-end.ticks,
       cached:ours?duplicate.data.deduplicated:duplicate.data.replayed});
   }
   for(let i=0;i<pairs;i++)row.idle.push({ping:(await client.request('ping')).ms,b:(await ticks(b)).ms});
   for(let i=0;i<pairs;i++){
     const before=(await ticks(a)).ticks;
     const changed=await step(b,1);
     if(!changed.data.paused)throw Error('B failed to pause');
     const [s,p,t]=await Promise.all([step(a,42),client.request('ping'),ticks(b)]);
     const end=(await ticks(a)).ticks;
     row.overlap.push({a:s.ms,ping:p.ms,b:t.ms,a_ticks:end-before,b_observed:t.ticks,b_expected:stationary+i+1,b_ticks:t.ticks-stationary-i-1,b_first:t.ms<s.ms});
   }
   row.median={};
   for(const [list,keys] of [['idle',['ping','b']],['overlap',['a','ping','b']]])
     for(const key of keys)row.median[list+'_'+key+'_ms']=medianValue(row[list].map(x=>x[key]));
   row.ok=row.checks.every(x=>x.advanced===x.n&&x.paused&&x.duplicate_delta===0)&&row.overlap.every(x=>x.a_ticks===42&&x.b_ticks===0);
 }catch(e){row.error=e.stack.slice(0,1600);row.ok=false;}
 finally{
   for(const id of sessions){
     try{
       const res=ours?await client.call('godot_runtime_stop',{project_path:dir,instance:id}):
        await client.call('project.run.stop',{session:id,idempotencyId:randomUUID()});
       row.clean.push(ours?res.data.stopped&&!res.data.forced:res.data.exit?.exit_code===0);
     }catch(e){row.clean.push(false);row.cleanup_error=e.message;}
   }
   row.ok&&=row.clean.length===2&&row.clean.every(Boolean);
   await client.close();
 }
 console.log('SCORE '+JSON.stringify(row));
 return row;
}
const data={engine:runtime,platform:process.platform,godot,version:os.release(),node:process.version,sha256:{godot:sha(godot),host:sha(host),peer:sha(peer)},order,pairs,work,start,hostLog,runs:[]};
for(const which of order)data.runs.push(await compare(which==='A'));
data.finish=new Date().toISOString();
data.ok=data.runs.every(r=>r.ok);
fs.writeFileSync(output,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
console.log('COMPARISON '+JSON.stringify({engine:runtime,order,ok:data.ok,hostLog,output}));
if(!data.ok)process.exitCode=1;
