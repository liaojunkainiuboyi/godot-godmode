import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {Client,fixture,removeFixture,report,stopOwned,until} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {endpoint} from '../lib/config.mjs';
import fs from 'node:fs';
import http from 'node:http';

const project=fixture([
 'extends Node','var physics := 0','var rendered := 0','var writes := 0',
 'func _ready():','    InputMap.add_action("move_test")','    Engine.physics_ticks_per_second = 60',
 'func _physics_process(_delta):','    physics += 1',
 'func _process(_delta):','    rendered += 1',
 'func hit():','    writes += 1','    return writes',
 'func state():','    return [physics,rendered,writes,Input.is_action_pressed("move_test")]',
].join('\n'));
const owned=new Map(), r={ok:false,steps:[],queue:[],checks:[]};
let client=new Client(project);
const a=(...args)=>client.runtime('simA',...args);
const b=(...args)=>client.runtime('simB',...args);
const state=async()=>(await a('inspect',{op:'call',path:'/root/Main',method:'state'})).value;
const check=(name,ok)=>{assert.ok(ok,name);r.checks.push(name);};
const p={project_path:project,instance:'simA'};
try{
  await execute('install',{project_path:project});
  await client.init();
  r.doctor=(await client.call('doctor')).version;
  await Promise.all(['simA','simB'].map(async instance=>{
    const l=await client.runtime(instance,'launch',{headless:true,wait:true,max_fps:30,seed:77,start_paused:true});
    owned.set(instance,l.pid);
    assert(!l.reused&&l.ready&&l.protocol===2&&l.paused&&l.seed===77);
  }));
  check('two independent launch sessions',new Set(owned.values()).size===2);
  // Verify the connection really stays open and idle wall time does not
  // count against the next call. Avoid logging the private endpoint.
  const agent=new http.Agent({keepAlive:true,maxSockets:1});
  try{
    const ep=endpoint(p,'runtime');
    const inspect=id=>new Promise((resolve,reject)=>{
      const body=JSON.stringify({jsonrpc:'2.0',id,method:'runtime.status',params:{},deadline_ms:320});
      const q=http.request({hostname:'127.0.0.1',port:ep.port,path:'/rpc',agent,method:'POST',
        headers:{authorization:'Bearer '+ep.token,'content-type':'application/json','content-length':Buffer.byteLength(body),connection:'keep-alive'}},res=>{
        let payload='';
        res.setEncoding('utf8');res.on('data',s=>{payload+=s});res.on('error',reject);
        res.on('end',()=>{try{
          const data=JSON.parse(payload);
          resolve({ok:res.statusCode===200&&data.id===id&&data.result?.pid===ep.pid,reused:q.reusedSocket});
        }catch(e){reject(e)}});
      });
      q.setTimeout(3000,()=>q.destroy(Error('reused connection stalled')));
      q.on('error',reject);q.end(body);
    });
    const first=await inspect('fresh');
    await delay(510);
    const second=await inspect('after-idle');
    check('fresh request budget after HTTP connection idle time',first.ok&&!first.reused&&second.ok&&second.reused);
  }finally{agent.destroy()}
  const live=async()=>a('inspect',{op:'get_prop',path:'/root/Main',prop:'physics'});
  const startRead=await live();
  const burst=[];
  for(let i=1;i<=4;i++){
    const moved=await a('time',{op:'step',kind:'physics',frames:1});
    const value=await live();
    assert(moved.paused&&moved.frames===1&&value.value===startRead.value+i);
    burst.push(value.elapsed);
  }
  const observed=await a('inspect',{op:'status'});
  r.followup={...observed.followup,latency_ms:burst};
  check('live reads see fresh values without clock changes',observed.paused&&observed.followup?.polls<=48&&observed.followup?.reads<=4&&
    (await a('eval',{code:'return [Engine.max_fps,Engine.physics_ticks_per_second,Engine.time_scale]'})).value.join(',')==='30,60,1');
  for(const fps of [30,60,120]){
    await a('eval',{code:'Engine.max_fps = '+fps+'\nreturn Engine.max_fps'});
    for(const n of [1,5,10]){
      const start=await state();
      const step=await a('time',{op:'step',kind:'physics',frames:n});
      const end=await state();
      r.steps.push({fps,n,scene:end[0]-start[0],bridge:step.physics_ticks,paused:step.paused});
      assert(step.paused&&step.frames===n&&end[0]-start[0]===n&&step.physics_ticks===n);
      assert.deepEqual(await state(),end);
    }
  }
  check('scene counter exactly matches 9 steps',r.steps.length===9);
  await a('eval',{code:'Engine.max_fps = 30'});
  for(let i=0;i<3;i++){
    const slow=a('eval',{code:'await wait_frames(20)\nreturn 20'});
    const queued=a('inspect',{op:'status'});
    const ping=client.request('ping');
    const other=b('inspect',{op:'status'});
    const [slowRes,queuedRes,pong,fast]=await Promise.all([slow,queued,ping,other]);
    r.queue.push({wait:slowRes.elapsed,ping:pong.elapsed,other:fast.elapsed,ordered:queuedRes.elapsed});
    assert(fast.pid===owned.get('simB') && fast.elapsed<slowRes.elapsed && pong.elapsed<slowRes.elapsed);
    assert(queuedRes.pid===owned.get('simA') && queuedRes.elapsed>slowRes.elapsed-5);
  }
  const hit={op:'call',path:'/root/Main',method:'hit',idempotency_key:'damage-1'};
  assert.equal((await a('inspect',hit)).value,1);
  await client.close();
  client=new Client(project);
  await client.init();
  const duplicate=await a('inspect',hit);
  check('reconnect + idempotent replay',duplicate.value===1&&duplicate.deduplicated&&(await state())[2]===1);
  await a('inspect',{...hit,method:'state'},'KEY_CONFLICT');
  check('conflicting reuse rejected',(await state())[2]===1);
  const slow=a('eval',{code:'await wait_frames(12)\nreturn 1'});
  await a('inspect',{...hit,idempotency_key:'queued_expire',timeout:100},'TIMEOUT');
  await slow;
  check('expired writes never reach the bridge',(await state())[2]===1);
  await a('input',{action:'move_test',mode:'hold',duration_ms:5000,timeout:250},'TIMEOUT');
  await delay(150);
  check('timed out action released',!(await state())[3]);
  client.send('tools/call',{name:'godot_runtime_input',arguments:{...p,action:'move_test',mode:'hold',duration_ms:5000}},100001);
  const directState=async()=>(await execute('runtime.call',{...p,path:'/root/Main',method:'state'})).value;
  await until(async()=>(await directState())[3]);
  client.send('notifications/cancelled',{requestId:100001,reason:'test'});
  await until(async()=>!(await directState())[3],2000);
  check('MCP cancellation releases key and suppresses reply',!client.notifications.some(n=>n.id===100001));
  await a('time',{op:'step',kind:'physics',frames:9999,timeout:300},'TIMEOUT');
  await delay(200);
  const stopped=await state();
  check('physics stops on timeout',(await a('inspect',{op:'status'})).paused && (await state())[0]===stopped[0]);
  // Simulate a transient discovery failure. Restore the original bytes without printing credentials.
  const f=endpoint(p,'runtime');
  const file=(await execute('runtime.instances',{project_path:project})).instances.find(x=>x.pid===f.pid).file;
  const original=fs.readFileSync(file);
  try{
    fs.unlinkSync(file);
    const recovering=execute('runtime.status',p);
    await delay(55);
    fs.writeFileSync(file,original,{flag:'wx'});
    check('transient disconnect recovered',(await recovering).pid===f.pid);
  }finally{if(!fs.existsSync(file))fs.writeFileSync(file,original,{flag:'wx'});}
  r.ok=true;
} catch(err){r.error=err.stack;r.details=err.details;process.exitCode=1;}
finally{
  await client.close();
  await stopOwned(project,owned);
  removeFixture(project);
  report('transport',r);console.log(JSON.stringify(r));
}
