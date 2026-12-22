import {fixture,removeFixture,Client,stopOwned,report,out,until} from './testkit.mjs';
import {execute} from '../lib/commands.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const project=fixture([
  'extends Node','signal changed(amount: int)','var score := 0','var stall := false',
  'func _process(_delta):','    if stall:','        OS.delay_msec(90)','        stall = false',
  'func add(n: int):','    score += n','    changed.emit(score)','    return score'
].join('\n'),'[node name="TestButton" type="Button" parent="."]\ntext = "Check"');
const r={ok:false,checks:[]},owned=new Map(),client=new Client(project);
const check=(label,ok)=>{assert.ok(ok,label);r.checks.push(label);};
const headless=process.argv.includes('--headless');
const run=(op,fields={})=>client.runtime('profiler','inspect',{op,...fields});
const name='score-changed',node='/root/Main',args={path:node,method:'add',args:[5]};
try{
  await execute('install',{project_path:project});
  const init=await client.init();
  check('resources supported',init.capabilities.resources.subscribe);
  await client.request('resources/list');
  const l=await client.runtime('profiler','launch',{wait:true,max_fps:60,headless});
  owned.set('profiler',l.pid);
  const resources=(await client.request('resources/list')).resources;
  check('resource list update',client.notifications.some(m=>m.method==='notifications/resources/list_changed'));
  const uri=resources.find(x=>x.uri.endsWith('/runtime/profiler/events')).uri;
  await client.request('resources/subscribe',{uri});
  await run('watch_signal',{path:node,name,signal:'changed'});
  await run('call',args);
  await until(()=>client.notifications.some(m=>m.method==='notifications/resources/updated'&&m.params.uri===uri));
  const eventData=JSON.parse((await client.request('resources/read',{uri})).contents[0].text);
  r.event=eventData.events[0];
  check('real Godot signal read through MCP resource',r.event.arguments[0]===5&&r.event.name===name);
  await client.request('resources/unsubscribe',{uri});
  const count=client.notifications.length;
  await run('call',args);
  await delay(700);
  check('unsubscribe suppresses further updates',client.notifications.length===count);
  const next=await run('events',{after:eventData.next_after});
  check('event cursor',next.events.length===1&&next.events[0].arguments[0]===10);
  await run('unwatch_signal',{name});
  await run('call',args);
  check('disconnect signal',(await run('events')).events.length===2);
  await run('profile_start',{frames:600,hitch_ms:60,watch:[{path:node,prop:'score'}]});
  await run('profile_mark',{name:'before-stall'});
  await run('set_prop',{path:node,prop:'stall',value:true});
  await run('call',args);
  await delay(220);
  const report_path=path.join(out,'stall.json');
  const result=await run('profile_stop',{report_path});
  const data=JSON.parse(fs.readFileSync(report_path,'utf8'));
  const frames=data.samples;
  r.stats=result.stats.frame_ms;r.worst=result.worst[0];
  check('wall-time hitch detection',result.hitches>=1&&r.stats.max>=85&&frames.length===result.frames);
  check('profile markers and property observations',frames.some(f=>f.marker==='before-stall')&&frames.some(f=>f.watch[0]===20));
  const profile=await run('profile',{frames:8,samples:true});
  check('bounded profile is contiguous',profile.samples.length===8&&profile.samples.every((x,i,a)=>!i||x.engine_frame===a[i-1].engine_frame+1));
  if(!headless){
    const output_path=path.join(out,'mcp-inline.png');
    const raw=await client.raw('runtime_capture',{instance:'profiler',output_path});
    const image=raw.content[1];
    check('native PNG result',image?.type==='image'&&image.mimeType==='image/png'&&Buffer.from(image.data,'base64').equals(fs.readFileSync(output_path)));
    check('inline opt out',(await client.raw('runtime_capture',{instance:'profiler',output_path,embed_image:false})).content.length===1);
  }
  r.ok=true;
}catch(err){r.error=err.stack;r.details=err.details;try{r.logs=(await run('logs',{limit:8})).logs;}catch{}process.exitCode=1;}
finally{
  await client.close();await stopOwned(project,owned);removeFixture(project);
  report('resources',r);console.log(JSON.stringify(r));
}
