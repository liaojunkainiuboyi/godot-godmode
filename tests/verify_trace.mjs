import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Client,fixture,removeFixture,stopOwned,report,out,until} from './testkit.mjs';
import {install,endpoint} from '../lib/config.mjs';
const r={ok:false,checks:[]},owned=new Map();
const project=fixture([
 'extends Node','var ticks:=0','var coins:=0','var location:=Vector3(0,1,2)','var flash:=false',
 'var offset:=0.0','var transient:=false','var word:="示例 · 101"','var changed:=false',
 'func _ready():','    InputMap.add_action("advance")',
 'func _physics_process(_delta):','    ticks+=1','    if Input.is_action_pressed("advance"):',
 '        coins+=1','        location.x+=0.25','    flash=transient and ticks==7',
 '    location.z=2.0+offset','    if changed and ticks==8:','        $Extra.queue_free()'
].join('\n'),'[node name="Extra" type="Node2D" parent="."]');
const client=new Client(project),names=['one','two','three'];
const targets=[{path:'.',props:['ticks','coins','location','flash','word']}];
const tick=(tick,pressed)=>({kind:'action',action:'advance',tick,pressed});
const tape={format:1,hz:60,scene:'res://main.tscn',ticks:18,events:[tick(2,true),tick(12,false)]};
const run=(instance,tool,args={},code)=>client.runtime(instance,tool,{timeout:35000,...args},code);
const qa=(op,options,instance,extra={},code)=>client.call('qa',{op,options,...(instance?{instance}:{}),timeout:40000,...extra},code);
const look=(instance,options={},code)=>client.call('world',{op:'observe',instance,options:{targets,...options}},code);
const set=(id,prop,value)=>run(id,'inspect',{op:'set_prop',path:'/root/Main',prop,value});
const state=id=>run(id,'inspect',{op:'status'});
const check=(name,b)=>{assert(b,name);r.checks.push(name)};
const a=names[0],b=names[1],c=names[2];
const baseFile=path.join(out,'trace-runtime.json');
const play=async(id,rate)=>{
 const s=await run(id,'launch',{headless:true,start_paused:true,seed:123,max_fps:rate,wait:true});
 assert(!s.reused);owned.set(id,s.pid);assert(s.ready&&s.paused);return s;
};
const reset=async()=>{
 for(const id of names)await run(id,'inspect',{op:'restore',name:'origin'});
};
try{
 install({project_path:project});
 r.server=(await client.init()).serverInfo;
 r.version=(await client.call('doctor')).version;
 for(const [i,id]of names.entries()){
  await play(id,[30,60,90][i]);
  await run(id,'inspect',{op:'snapshot',name:'origin',targets:[{path:'.',props:['ticks','coins','location','transient','flash','offset','changed']}]});
 }
 check('three independently paused engines',new Set(owned.values()).size===3);
 const initial=await look(a);r.initial=initial;
 check('one read, five fields including UTF-8',initial.count===5&&initial.values[4]==='示例 · 101'&&initial.values[2][2]===2);
 const delta=await look(a,{since:initial.revision});
 check('stable digest, empty delta',delta.changed===0&&delta.revision===initial.revision&&delta.values===undefined);
 await set(a,'coins',77);
 const change=await look(a,{since:initial.revision});
 check('exact delta old and new',change.changed===1&&change.changes[0].before===0&&change.changes[0].value===77&&change.changes[0].prop==='coins');
 await look(a,{since:initial.revision,targets:[{path:'Extra',props:['position']}]},'CONFLICT');
 await look(a,{since:'0'.repeat(64)},'STALE_OBSERVATION');
 await look(a,{targets:[{path:'.',props:['ticks','ticks']}]},'INVALID_ARGUMENT');
 await look(a,{targets:[{path:'.',props:['missing']}]},'NOT_FOUND');
 await look(a,{targets:[{path:'.',props:['script']}]},'INVALID_ARGUMENT');
 check('field set and stale revisions rejected',true);
 const mismatch=await qa('converge',{instances:names,targets});
 check('peer divergence without writes',!mismatch.passed&&mismatch.latest.comparisons.every(q=>q.first_difference.prop==='coins'));
 await reset();
 const equal=await qa('converge',{instances:names,targets,stable:3,interval_ms:25,wait_ms:2500});
 check('three successive equal samples',equal.passed&&equal.streak===3);
 await qa('lockstep',{instances:[a,a],targets,tape},null,{},'INVALID_ARGUMENT');
 await qa('lockstep',{instances:[a,'absent'],targets,tape},null,{},'BRIDGE_UNREACHABLE');
 await qa('lockstep',{instances:names,targets,tape:{...tape,hz:90}},null,{},'INVALID_ARGUMENT');
 check('invalid peer plans never advance', (await state(a)).physics_ticks===0);
 const normal=await qa('lockstep',{instances:names,targets,tape,samples:true});
 check('three rates agree after every tick',normal.passed&&normal.peers.every(x=>x.paused&&x.events===2&&x.summary.final[0]===18&&x.summary.final[1]===10&&x.trace.rows.length===19));
 const rows=normal.peers[0].trace.rows;
 check('press and release boundaries',rows[2][1]===0&&rows[3][1]===1&&rows[12][1]===10&&rows[13][1]===10&&rows[18][2][0]===2.5);
 await reset();
 await set(c,'transient',true);
 const pop=await qa('lockstep',{instances:names,targets,tape},null,{report_path:baseFile});
 r.transient=pop.comparisons[1];
 check('single-tick regression with identical final states',!pop.passed&&pop.comparisons[0].passed&&r.transient.first_tick===7&&r.transient.last_tick===7&&r.transient.divergent_samples===1&&r.transient.first_difference.prop==='flash'&&pop.peers[2].summary.final[3]===false);
 const archived=JSON.parse(fs.readFileSync(baseFile,'utf8'));
 const original=archived.peers[0].trace,other=archived.peers[2].trace;
 check('full evidence saved, compact response',!pop.peers[0].trace&&original.rows.length===19);
 const offline=await qa('compare_trace',{reference:original,actual:other});
 check('offline reproduction',!offline.passed&&offline.first_tick===7&&offline.max_abs_delta===0);
 await qa('compare_trace',{reference:original,actual:{...other,rows:other.rows.slice(1)}},null,{},'INVALID_ARGUMENT');
 await reset();
 await set(b,'offset',0.0001);
 const drift=await qa('trace',{targets,tape,reference:original,samples:true},b);
 const approximate=await qa('compare_trace',{reference:original,actual:drift,tolerance:0.001});
 check('real float drift and tolerance',!drift.passed&&drift.comparison.first_tick===1&&approximate.passed&&approximate.max_abs_delta>0);
 const fresh=await qa('trace',{targets,tape,reference:original},a);
 check('equal trace, no row payload requested',fresh.passed&&!fresh.trace&&fresh.summary.state_sha256===pop.peers[0].summary.state_sha256);
 await reset();
 const start=(await state(a)).physics_ticks;
 await qa('trace',{targets,reference:original,frames:3},a,{},'CONFLICT');
 await qa('trace',{targets,frames:4000},a,{},'INVALID_ARGUMENT');
 await qa('trace',{targets,tape:{...tape,events:[{kind:'action',tick:1,action:'missing',pressed:true}]}},a,{},'INVALID_ARGUMENT');
 check('incompatible reference and malformed tape leave game still',start===(await state(a)).physics_ticks);
 await set(a,'changed',true);
 await qa('trace',{targets:[{path:'Extra',props:['position']}],frames:15},a,{},'CONFLICT');
 check('freed object fails closed and pauses', (await state(a)).paused);
 const id=client.id+1;
 const pending=qa('trace',{targets,tape:{...tape,ticks:1200,events:[tick(0,true)]}},b,{timeout:400},'TIMEOUT');
 const timeout=await pending;assert.equal(timeout.errorCode,'TIMEOUT');
 await until(async()=> (await state(b)).paused);
 const cleanup=await run(b,'eval',{code:'return Input.is_action_pressed("advance")'});
 check('timeout pauses and releases held action',!cleanup.value&&client.id>id);
 const cap=await qa('trace',{targets,frames:1},b);
 check('trace can restart after cancellation',cap.passed&&cap.paused);
 for(const name of names){
  const reply=await run(name,'stop');assert(reply.stopped&&!reply.forced);owned.delete(name);
 }
 check('clean shutdown',names.every(instance=>!endpoint({project_path:project,instance},'runtime')));
 r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;r.project=project;process.exitCode=1}
finally{await stopOwned(project,owned);await client.close();report('trace',r);if(r.ok)removeFixture(project);console.log(JSON.stringify(r))}
