import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Client,fixture,report,removeFixture,until,stopOwned} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {alive,listRuntimeInstances} from '../lib/config.mjs';
const project=fixture([
  'extends Node',
  'func _ready():',
  '    var f := FileAccess.open("res://.godot/start-" + str(OS.get_process_id()),FileAccess.WRITE)',
  '    f.store_string("started")',
  '    f.close()',
  '    get_tree().create_timer(16.0,true,false,true).timeout.connect(get_tree().quit)',
].join('\n'));
const r={ok:false,checks:[],races:[]};
const check=(label,ok)=>{assert.ok(ok,label);r.checks.push(label);};
const p={project_path:project};
const clients=Array.from({length:4},()=>new Client(project)),owned=new Map();
const seen=()=>fs.readdirSync(project+'/.godot').filter(x=>/^start-\d+$/.test(x)).map(x=>Number(x.slice(6)));
const instance='race';
const launch=(client,wait)=>client.runtime(instance,'launch',{wait,headless:true,start_paused:true,max_fps:30});
try{
  await execute('install',p);
  await Promise.all(clients.map(c=>c.init()));
  for(const wait of [false,true]){
    const starts=await Promise.all(clients.map(c=>launch(c,wait)));
    const status=await launch(clients[0],true);
    owned.set(instance,status.pid);
    r.races.push({wait,pids:starts.map(s=>s.pid),reused:starts.map(s=>!!s.reused),status_pid:status.pid});
    check('only one launch across processes, wait='+wait,starts.filter(s=>!s.reused).length===1&&starts.every(s=>s.pid===status.pid));
    check('independent startup files, wait='+wait,seen().length===r.races.length&&seen().filter(alive).length===1);
    if(process.platform==='win32'){
      const alias=await clients[1].runtime('RACE','launch',{headless:true,wait:true});
      check('case-insensitive file alias, wait='+wait,alias.reused&&status.pid===alias.pid);
    }
    await stopOwned(project,owned);owned.clear();
  }
  // stop --all is exercised only inside this private temporary project.
  const games=await Promise.all(clients.slice(0,2).map((c,i)=>c.runtime('own'+i,'launch',{headless:true,wait:true})));
  for(const [i,g] of games.entries())owned.set('own'+i,g.pid);
  const all=await clients[0].call('runtime_stop',{all:true});
  check('owned group stopped',all.stopped_all&&all.count===2&&all.instances.every(x=>x.stopped&&!x.forced&&!alive(x.pid)));
  r.ok=true;
}catch(e){r.error=e.stack;r.details=e.details;}
finally{
  await Promise.all(clients.map(c=>c.close()));
  for(const i of listRuntimeInstances(p))owned.set(i.instance_id,i.pid);
  await stopOwned(project,owned);
  if(fs.existsSync(project+'/.godot'))await until(()=>!seen().some(alive),20000);
  removeFixture(project);r.cleaned=true;
  report('lifecycle',r);console.log(JSON.stringify(r));
  if(!r.ok)process.exitCode=1;
}
