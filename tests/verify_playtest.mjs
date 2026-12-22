import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fixture,removeFixture,Client,stopOwned,report,out} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
const project=fixture([
  'extends Node','var ticks := 0','var distance := 0','var count := 0',
  'var inventory := [10,20,30]','var custom_rng := RandomNumberGenerator.new()',
  'func _ready():','    InputMap.add_action("drive")','    custom_rng.seed = 22',
  'func _physics_process(_delta):','    ticks += 1','    if Input.is_action_pressed("drive"):','        distance += 1',
  'func _input(event):','    if event is InputEventKey and event.pressed:','        count += 1',
  'func state():','    return [ticks,distance,count,inventory[0],Input.is_action_pressed("drive")]'
].join('\n'),[
  '[node name="Block" type="ColorRect" parent="."]','offset_right = 160.0','offset_bottom = 90.0',
  'color = Color(0.01,0.9,0.25,1)'
].join('\n'));
const owned=new Map(), client=new Client(project), instance='pilot';
const call=(...args)=>client.runtime(instance,...args);
const inspect=(op,params={},expected)=>call('inspect',{op,...params},expected);
const evalCode=async code=>(await call('eval',{code})).value;
const state=async()=>(await inspect('call',{path:'/root/Main',method:'state'})).value;
const r={ok:false,checks:[]};
const check=(name,ok)=>{assert.ok(ok,name);r.checks.push(name);};
const headless=process.argv.includes('--headless');
const tape_path=path.join(out,'test-input.json'),report_path=path.join(out,'scenario.json');
const reference=path.join(out,'green.png'),actual=path.join(out,'red.png'),diff_path=path.join(out,'difference.png');
try{
  fs.mkdirSync(out,{recursive:true});
  await execute('install',{project_path:project});
  await client.init();
  const l=await call('launch',{wait:true,seed:91,start_paused:true,max_fps:30,headless});
  owned.set(instance,l.pid);
  const step=frames=>call('time',{op:'step',frames,kind:'physics'});
  const snap=await inspect('snapshot',{name:'begin'});
  check('snapshot with script fields',snap.properties>=5);
  const random=await evalCode('return scene.custom_rng.randi()');
  await call('time',{op:'seed',seed:923});
  const first=await evalCode('return randi()');
  await call('time',{op:'seed',seed:923});
  check('seed repeated',first===await evalCode('return randi()'));
  await call('input',{op:'record_start',injected_only:true});
  await call('input',{action:'drive',mode:'press'});
  await step(8);
  await call('input',{action:'drive',mode:'release'});
  await step(4);
  const rec=await call('input',{op:'record_stop',tape_path});
  const tape=JSON.parse(fs.readFileSync(tape_path,'utf8'));
  r.recorded=await state();
  check('12 tick recording with 8 tick hold',rec.events===2&&rec.ticks===12&&r.recorded[1]===8&&!r.recorded[4]);
  await evalCode('scene.inventory[0] = 99');
  await inspect('restore',{name:'begin'});
  check('restore arrays and dedicated RNG',(await state())[3]===10&&await evalCode('return scene.custom_rng.randi()')===random);
  r.playback=[];
  for(const fps of [30,60,120]){
    await inspect('restore',{name:'begin'});
    await evalCode('Engine.max_fps = '+fps);
    const play=await call('input',{op:'replay',...(fps===30?{tape_path}:{tape})});
    const s=await state();
    assert.deepEqual(s,r.recorded);
    r.playback.push({fps,state:s,events:play.events_played});
    assert.equal(play.events_played,2);
  }
  check('three identical replays',r.playback.length===3);
  await call('input',{op:'replay',tape:{...tape,events:[{tick:-1,kind:'key'}]}},'INVALID_ARGUMENT');
  await inspect('restore',{name:'begin'});
  const condition={path:'/root/Main',prop:'ticks',op:'gte',value:7};
  const until=await call('time',{op:'step_until',kind:'physics',condition,frames:100});
  check('conditional physics step stops at first match',until.frames===7&&until.matched&&(await state())[0]===7);
  const some=await call('time',{op:'step_until',frames:5,condition});
  check('already true consumes zero frames',some.frames===0);
  await call('time',{op:'step_until',kind:'physics',frames:2,condition:{...condition,value:100}},'CONDITION_NOT_MET');
  check('unmet budget stops paused',(await state())[0]===9&&(await inspect('status')).paused);
  await inspect('assert',{condition:{all:[condition,{path:'/root/Missing',op:'missing'},{metric:'node_count',op:'gt',value:0}]}});
  await inspect('assert',{condition:{...condition,value:2000}},'ASSERTION_FAILED');
  await inspect('wait',{condition:{...condition,value:2000},wait_ms:90},'TIMEOUT');
  await call('time',{op:'pause',enabled:false});
  const awaited=await inspect('wait',{condition:{...condition,value:30},wait_ms:1500});
  check('wait for live condition',awaited.matched&&awaited.actual>=30);
  const scenario=await inspect('test',{steps:[{op:'restore',name:'begin'},{op:'replay',tape_path},{op:'assert',condition:{prop:'distance',value:8}}],report_path});
  check('scenario report',scenario.passed && JSON.parse(fs.readFileSync(report_path)).steps.length===3);
  const failure=await inspect('test',{steps:[{op:'assert',condition:{prop:'distance',value:9}},{op:'step',frames:30}]},'SCENARIO_FAILED');
  check('failed assertion halts scenario',failure.details.steps.length===1&&(await state())[1]===8);
  const stopped=await inspect('test',{steps:[
    {op:'input',action:'drive',mode:'press'},{op:'assert',condition:{prop:'distance',value:9999}},
    {op:'input',action:'drive',mode:'release'}]},'SCENARIO_FAILED');
  check('failed scenario releases held action',stopped.details.cleanup.released===1&&!(await state())[4]);
  await inspect('snapshot',{name:'one',targets:[{path:'/root/Main',props:['distance']}]});
  check('list and remove checkpoint',(await inspect('snapshots')).count===2&&(await inspect('drop_snapshot',{name:'one'})).deleted);
  await inspect('restore',{name:'one'},'INVALID_ARGUMENT');
  if(!headless){
    await call('capture',{output_path:reference});
    await evalCode('scene.get_node("Block").color = Color.RED');
    await call('capture',{output_path:actual});
    const fail=await call('capture',{op:'compare',reference,actual,diff_path,tolerance:2},'IMAGE_MISMATCH');
    r.difference=fail.details;
    check('difference image detects intentional change',fail.details.changed>5000&&fs.statSync(diff_path).size>100);
    const equal=await call('capture',{op:'compare',reference,actual:reference});
    check('same image passes',equal.passed&&equal.changed===0);
    const masked=await call('capture',{op:'compare',reference,actual,ignore_rects:[[0,0,180,110]]});
    check('mask skips intended area only',masked.passed&&masked.ignored===19800);
  }
  r.ok=true;
}catch(err){
  r.error=err.stack;r.details=err.details;
  try{r.logs=(await inspect('logs',{limit:10})).logs;}catch{}
  process.exitCode=1;
}finally{
  await client.close();await stopOwned(project,owned);
  removeFixture(project);
  report('playtest',r);console.log(JSON.stringify(r));
}
