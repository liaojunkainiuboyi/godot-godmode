import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {install} from '../lib/config.mjs';
import {Client,fixture,report,out,stopOwned,removeFixture} from './testkit.mjs';
const project=fixture(`extends Node
var loose:Array=[]
var counter:=0
func allocate()->int:
	for i in 3:
		var n:=Node3D.new()
		n.name="Detached_"+str(counter)
		counter+=1
		loose.append(n)
	return loose.size()
func release()->int:
	for n in loose:n.free()
	loose.clear()
	return loose.size()
func _exit_tree()->void:
	release()
`);
const owned=new Map(),c=new Client(project),instance='memory';
const r={ok:false,checks:[],started:new Date().toISOString()};
const check=(label,b)=>{assert(b,label);r.checks.push(label)};
const run=(tool,args)=>c.runtime(instance,tool,{...args,timeout:30000});
const change=async method=>(await run('inspect',{op:'call',path:'/root/Main',method})).value;
const test=(options={},err,report_path)=>c.call('review',{op:'memory',options,instance,timeout:15000,report_path},err);
const baseline=path.join(out,'memory-initial.json');
try{
 install({project_path:project});await c.init();
 const boot=await run('launch',{headless:true,start_paused:true,wait:true});
 assert(!boot.reused);owned.set(instance,boot.pid);
 const initial=r.initial=await test({},undefined,baseline);
 const detail=initial.snapshot.ids_supported;
 check('Snapshot includes debug memory counters',initial.passed&&initial.snapshot.debug&&initial.snapshot.pid===boot.pid&&initial.snapshot.counts.peak_static_bytes>=initial.snapshot.counts.static_bytes);
 check('New unattached nodes exist',await change('allocate')===3);
 const held=r.held=await test({baseline,samples:3,interval_ms:30,max_growth:{orphans:0},max_retained:0},undefined,path.join(out,'memory-held.json'));
 check('Count growth is observed',held.growth.orphans===3&&!held.passed&&held.issues.length===2);
 if(detail)check('Identity intersection across three samples',held.orphan_delta.retained.length===3&&held.orphan_delta.retained.every(n=>n.class==='Node3D'&&n.name.startsWith('Detached_')&&!n.queued)&&held.orphan_delta.samples_present===3);
 else check('Older engine reports missing IDs',held.orphan_delta===null&&!!held.issues.find(x=>x.counter==='retained').reason);
 const short=await test({baseline,limit:1,max_retained:0});
 check('Truncation cannot certify a zero orphan budget',!short.passed&&short.orphan_delta===null&&(!detail||short.snapshot.truncated));
 const quiet=await test({baseline:held.snapshot,max_growth:{orphans:0},samples:2});
 check('A stable count has zero growth',quiet.passed&&quiet.growth.orphans===0);
 check('Release test objects',await change('release')===0);
 const released=r.released=await test({baseline:held.snapshot,samples:2,max_growth:{orphans:0}});
 check('Recovery observed',released.passed&&released.growth.orphans===-3&&(!detail||released.orphan_delta.removed.length===3));
 const stable=await test({baseline,max_growth:{orphans:0},detail:false});
 check('Return to original count with details disabled',stable.passed&&stable.growth.orphans===0&&stable.snapshot.orphans.length===0);
 await test({baseline:{...initial.snapshot,epoch:'1-1'}},'INSTANCE_CHANGED');
 await test({samples:1000},'INVALID_ARGUMENT');
 await test({baseline},'INVALID_ARGUMENT',baseline);
 check('Reject stale baseline, invalid samples and report alias',fs.existsSync(baseline));
 r.ok=true;
}catch(e){r.error={stack:e.stack,details:e.details,code:e.errorCode};console.error(JSON.stringify(r.error).slice(0,1150));process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();r.finished=new Date().toISOString();report('memory',r);console.log(r.ok,r.checks.length);removeFixture(project)}
