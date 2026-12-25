import assert from 'node:assert/strict';
import {Client,fixture,removeFixture,report} from './testkit.mjs';
import {compact} from '../lib/discovery.mjs';
import {CURRENT} from '../lib/mcp-protocol.mjs';
import {withGuidance} from '../lib/guidance.mjs';
const project=fixture('extends Node\n');
const checks=[];
const verify=(name,ok)=>{assert(ok,name);checks.push(name)};
const result={ok:false,checks};
const meta={'io.modelcontextprotocol/protocolVersion':CURRENT,'io.modelcontextprotocol/clientCapabilities':{}};
const docs='godot://guide/';
async function test(profile,mode,opts,run){
 const client=new Client(project,{GP_PROFILE:profile,GP_DISCOVERY:mode,GP_TOOLSETS:'',GP_GUIDANCE:'compact',GP_DIRECTORY:'adaptive',GP_EXTENSION_PROJECT:'',...opts});
 try{
  const init=await client.init();
  const find=async options=>mode==='full'?client.call('project',{op:'catalog',options}):(await client.request('tools/call',{name:'godot_find',arguments:options})).structuredContent;
  await run(client,init,find);
 }finally{await client.close()}
}
try{
 for(const profile of ['full','read','play']){
  const index=compact(profile);
  const all=index.find({query:''}).route_index;
  for(const query of all){
   const x=index.find({query,schema:true,limit:1});
   const hint=x.items[0].guide;
   assert(hint?.requires&&hint.verify&&JSON.stringify(hint).length<180,query);
   assert.equal(x.workflow,undefined);
  }
  verify(profile+' every exact route has bounded guidance',all.length===({full:202,read:40,play:49})[profile]);
  for(const mode of ['full','search']){
   const tag=profile+' '+mode+' ';
   await test(profile,mode,{},async(c,init,find)=>{
    const entry=mode==='full'?'godot_project':'godot_find';
    verify(tag+'brief instructions',init.instructions.includes(entry)&&init.instructions.length<450);
    const modern=await c.request('server/discover',{_meta:meta});
    verify(tag+'stateless discovery',modern.instructions===init.instructions&&modern.capabilities.resources);
    const list=(await c.request('resources/list')).resources.filter(x=>x.uri.startsWith(docs));
    verify(tag+'guide visibility',profile==='full'?list.length===12:list.length>0&&list.length<12);
    for(const item of list){
     const body=(await c.request('resources/read',{uri:item.uri})).contents[0].text;
     assert.match(body,/\p{Script=Han}/u);
     if(item.uri===docs+'capabilities')for(const r of all)assert(body.includes(r+' · '),r);
     if(profile!=='full')assert(!/runtime\.set_prop|editor\.eval|blender\.send|project\.batch/.test(body));
    }
    await assert.rejects(c.request('resources/read',{uri:docs+'../private'}));
    const weak={query:'椅子腿没挨着地板',limit:1};
    const first=await find(weak),repeat=await find(weak);
    verify(tag+'first page and reuse',first.directory&&!repeat.directory&&repeat.directory_ref&&first.items[0].route===repeat.items[0].route);
    const restored=await find(repeat.directory_ref);
    assert.deepEqual(restored.directory,first.directory);
    verify(tag+'zero results always have directory',!!(await find({query:'zzzzzzzzzzz_nonexistent.xxxxx'})).directory);
    const plan=(await find({query:'检查桌椅有没有悬空或者穿模'})).workflow;
    verify(tag+'visible workflow',plan?.includes('world.support')&&plan.includes('world.overlap')&&plan.length<=4&&plan.every(r=>all.includes(r)));
    const args=mode==='full'?{name:'godot_project',arguments:{project_path:project,op:'catalog',options:weak}}:{name:'godot_find',arguments:weak};
    const fresh=await c.request('tools/call',{...args,_meta:meta});
    verify(tag+'stateless isolated',!!fresh.structuredContent.directory);
    if(profile==='full'){
     const perf=await find({query:'游戏为什么这么卡'});
     verify(tag+'frame hitches',perf.workflow?.includes('runtime.perf'));
     for(const [query,target] of [
      ['NPC走不过去','world.route'],['按钮按了没反应','world.ui_audit'],['游戏内存泄漏','review.memory'],
      ['游戏没声音','review.audio'],['断点处调用栈','debug.stack'],['资源丢失','project.audit'],
      ['导出失败','build.doctor'],['联机不同步','qa.multiplayer']
     ]){
      const flow=(await find({query})).workflow;
      verify(tag+target,flow?.includes(target)&&flow.length<=4&&!flow.includes('build.export'));
     }
     const op={project_path:project,instance:'r4absent'};
     const call=mode==='full'?{name:'godot_runtime_inspect',arguments:{...op,op:'tree'}}:{name:'godot_dispatch',arguments:{route:'runtime.tree',args:op}};
     const offline=(await c.request('tools/call',call)).structuredContent;
     verify(tag+'offline diagnostic',!offline.ok&&offline.recovery?.steps.includes('runtime.instances'));
    }
   });
  }
 }
 await test('full','full',{GP_TOOLSETS:'core'},async c=>{
  const get=async()=> (await c.request('resources/read',{uri:docs+'capabilities'})).contents[0].text;
  assert(!(await get()).includes('world.support'));
  await c.call('toolsets',{op:'enable',groups:['world']});
  assert((await get()).includes('world.support'));
  await c.call('toolsets',{op:'disable',groups:['world']});
  verify('tool selection refreshes guide',!(await get()).includes('world.support'));
 });
 await test('full','full',{GP_GUIDANCE:'off'},async(c,init,find)=>{
  verify('optional guidance off',!init.instructions&&!(await find({query:'runtime.tree',schema:true})).items[0].guide);
 });
 for(const body of [{ok:false,errorCode:'FORBIDDEN'},{ok:true,dry_run:true},{ok:true,passed:false},{ok:true,complete:false}]){
  assert.equal(withGuidance('runtime.launch',body,()=>true),body);
 }
 verify('suggestions respect filtered routes',withGuidance('runtime.launch',{ok:true},new Set(['runtime.launch','runtime.status'])).recommended_next.join()==='runtime.status');
 result.ok=true;
} catch(e){result.error=e.stack;console.error(e);process.exitCode=1}
finally{removeFixture(project);report('guidance',result);console.log('guidance',result.ok,checks.length)}
