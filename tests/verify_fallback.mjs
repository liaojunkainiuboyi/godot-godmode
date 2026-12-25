// Exercise real MCP search requests in a throwaway project. No engine startup,
// extension execution, network calls, or edits through the tested connection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {inventory} from '../lib/access.mjs';
import {tools} from '../lib/toolbox.mjs';
import {Client,fixture,report,removeFixture} from './testkit.mjs';

const project=fixture('extends Node\n');
const summary={ok:false,started:new Date().toISOString(),checks:[],profiles:{}};
const mark=label=>summary.checks.push(label);
const sorted=xs=>Array.from(xs).sort();
const routes=specs=>specs.filter(s=>s.name!=='godot_toolsets').flatMap(s=>
 (s.inputSchema.properties.op?.enum??[undefined]).map(op=>tools.get(s.name).route({op})));
const weak='帮我检查一下医院里面有没有浮在空中的家具。';
const empty='小鹿吃了三根菠菜';
const unknown='unknown.operation_zzxxyy';
const custom='godot_custom_probe_lantern';
const marker='project_text_should_stay_out_of_directory';
const script='extends RefCounted\n## @mcp_tool '+marker+'\nstatic func probe_lantern(room: int) -> int:\n    return room\n';

async function session(mode,profile,fn,overrides={}){
 const client=new Client(project,{GP_DISCOVERY:mode,GP_PROFILE:profile,GP_TOOLSETS:'',GP_EXTENSION_PROJECT:'',...overrides});
 try{
  await client.init();
  const find=async(query,options={})=>{
   const args={query,...options};
   if(mode==='full')return client.call('project',{op:'catalog',options:args});
   const result=await client.request('tools/call',{name:'godot_find',arguments:args});
   assert(!result.isError);
   assert.deepEqual(result.structuredContent,JSON.parse(result.content[0].text));
   return result.structuredContent;
  };
  await fn(find,client);
 }finally{await client.close()}
}

function directory(page,expected){
 const seen=[];
 assert(page.directory&&Object.keys(page.directory).length);
 for(const {zh,en,operations} of Object.values(page.directory)){
  assert.match(zh,/\p{Script=Han}/u);
  assert.match(en,/[a-z]/i);
  assert(Array.isArray(operations)&&operations.length);
  for(const row of operations){
   assert.equal(row.length,3);
   const [route,cn,english]=row;
   assert.match(cn,/\p{Script=Han}/u,route);
   assert.match(english,/[a-z]/i,route);
   seen.push(route);
  }
 }
 assert.deepEqual(sorted(seen),sorted(expected));
 assert.equal(new Set(seen).size,seen.length);
 assert.equal(page.available,seen.length);
 assert(!JSON.stringify(page.directory).includes(marker));
}
function scoped(page,profile,expected,filtered=false){
 assert.equal(page.search_revision,3);
 assert.equal(page.profile,profile);
 assert.equal(page.available,expected.length);
 assert.equal(page.scope.profile_restricted,profile!=='full');
 assert.equal(page.scope.toolsets_filtered,filtered);
 assert.equal(page.next_offset!==null,page.has_more);
 assert(!Object.hasOwn(page,'quality'));
 if(page.directory)directory(page,expected);
 if(page.route_index)assert.deepEqual(sorted(page.route_index),sorted(expected));
 const {attempted,primary_count,added,removed,first_changed}=page.recovery;
 assert.equal(typeof attempted,'boolean');
 assert.equal(typeof first_changed,'boolean');
 assert(Number.isInteger(primary_count)&&primary_count>=0);
 assert(Number.isInteger(added)&&added>=0);
 assert(Number.isInteger(removed)&&removed>=0&&removed<=primary_count);
 assert.equal(page.count,primary_count+added-removed);
 if(!attempted){
  assert.equal(added,0);
  assert.equal(removed,0);
  assert.equal(first_changed,false);
 }
 if(added)assert.equal(page.recovery.reason,'expanded');
 const allow=new Set(expected);
 for(const route of [...page.items.map(x=>x.route),...page.related_routes,...page.suggested_queries.filter(Boolean)]){
  assert(allow.has(route),route);
 }
 if(profile!=='full'){
  const body=JSON.stringify(page);
  for(const denied of ['project.batch','runtime.set_prop','runtime.eval',custom,marker]){
   assert(!body.includes(denied),denied+' leaked into '+profile+' response');
  }
 }
}
async function profileChecks(mode,profile){
 const label=mode+' / '+profile;
 const expected=routes(inventory(profile));
 await session(mode,profile,async(find,c)=>{
  const browse=await find('',{limit:1});
  scoped(browse,profile,expected);
  directory(browse,expected);
  assert.equal(browse.items.length,1);
  assert.equal(browse.recovery.reason,'browse');
  assert.equal(browse.recovery.attempted,false);
  assert.equal(browse.route_index.length,expected.length);
  if(mode==='full'){
   const menu=await c.call('project',{op:'catalog'});
   assert(menu.options.project);
   assert.deepEqual(menu.directory,browse.directory);
   assert.deepEqual(sorted(routes((await c.request('tools/list')).tools)),sorted(expected));
   summary.profiles[profile]={visible:expected.length,groups:Object.keys(browse.directory).length};
  }else{
   assert.equal(expected.length,summary.profiles[profile].visible);
   const spec=(await c.request('tools/list')).tools.find(x=>x.name==='godot_find');
   for(const field of ['directory','stats'])assert.equal(spec.inputSchema.properties[field].type,'boolean');
  }
  mark(label+' bilingual directory covers every visible operation once');
  const batch=await Promise.all([
   find(weak,{limit:1}),find(weak,{limit:1,schema:true}),find(weak,{directory:false,limit:1}),
   find('runtime.perf',{schema:true}),find('runtime.perf',{directory:true}),find(empty,{schema:true}),
   find(unknown),find('Node3D.global_position'),find('😀！？，...'),find('改玩家速度')
  ]);
  for(const page of batch)scoped(page,profile,expected);
  const [first,typed,lean,exact,forced,miss,literal,member,symbol,edit]=batch;
  for(const page of [first,typed,lean]){
   assert.equal(page.recovery.attempted,true);
   assert(page.fallback_used);
   assert(!['high','exact'].includes(page.confidence));
   assert.equal(page.items[0].route,'world.support');
   assert.deepEqual(page.recovery,first.recovery);
  }
  assert.deepEqual(first.directory,browse.directory);
  assert.deepEqual(typed.directory,browse.directory);
  assert(typed.items[0].args.properties);
  assert(!Object.hasOwn(lean,'directory'));
  assert.deepEqual(lean.items,first.items);
  assert.deepEqual(lean.route_index,first.route_index);
  mark(label+' weak results auto-retry regardless of schema or directory format');
  assert.equal(exact.confidence,'exact');
  assert.equal(exact.items[0].route,'runtime.perf');
  assert.equal(exact.recovery.attempted,false);
  assert.equal(exact.recovery.reason,'matched');
  assert(!Object.hasOwn(exact,'directory'));
  assert.deepEqual(forced.directory,browse.directory);
  for(const page of [literal,member,symbol])assert.equal(page.recovery.attempted,false);
  assert.equal(literal.count,0);
  assert.equal(symbol.count,0);
  assert(member.items.every(x=>['project.docs','project.api'].includes(x.route)));
  mark(label+' explicit routes, class members and punctuation are never broadened');
  assert.equal(miss.recovery.primary_count,0);
  assert.equal(miss.recovery.attempted,true);
  assert.equal(miss.count,0);
  assert.deepEqual(miss.directory,browse.directory);
  assert.deepEqual(miss.route_index,browse.route_index);
  const reason=profile==='full'?'no_match':'restricted_scope';
  assert.equal(miss.recovery.reason,reason);
  assert.equal(literal.recovery.reason,reason);
  mark(label+' empty natural language gets a scoped retry and a complete directory');
  if(profile!=='full'){
   for(const q of ['runtime.set_prop','godot_project.batch','godot_runtime_inspect op=set_prop']){
    const blocked=await find(q,{schema:true});
    scoped(blocked,profile,expected);
    assert.equal(blocked.count,0);
    assert.equal(blocked.recovery.reason,literal.recovery.reason);
    assert.deepEqual(blocked.directory,literal.directory);
   }
   assert(['low','none'].includes(edit.confidence));
   if(mode==='search'){
    await assert.rejects(c.request('tools/call',{name:'godot_dispatch',arguments:{route:'runtime.set_prop',args:{}}}),e=>e.code===-32602);
   }
   mark(label+' denied routes and unknown routes receive the same scoped guidance');
  }else{
   // R2 returned no results for the first three, and only weak unrelated
   // neighbours for the final two. Require a real gain, not just a flag.
   for(const [query,target,initial] of [
    ['椅子腿没挨着地板','world.support',0],
    ['enemies fail to reach the hero','world.route',0],
    ['what did the avatar bump into','runtime.contacts',0],
    ['check for air underneath furniture','world.support',2],
    ['游戏里面一点动静都听不见','review.audio',1]
   ]){
    const recovered=await find(query,{schema:true});
    scoped(recovered,profile,expected);
    assert.equal(recovered.recovery.primary_count,initial,query);
    assert(recovered.recovery.attempted&&recovered.recovery.added>0,query);
    assert.equal(recovered.items[0]?.route,target,query);
    assert(recovered.items[0].args?.properties,query);
    assert(!['high','exact'].includes(recovered.confidence),query);
    assert.deepEqual(recovered.directory,browse.directory);
    assert.equal(recovered.items.length,new Set(recovered.items.map(x=>x.route)).size);
   }
   mark(label+' second pass actually recovers both empty queries and weak mismatches');
   for(const [query,route] of [
    ['抓张图','runtime.capture'],
    ['铺几格砖','workshop.paint'],
    ['把当前关卡存好','editor.save_scene'],
    ['给我再扫一下资源文件夹','editor.reload_fs'],
    ['断点这里谁调用了当前函数','debug.stack'],
    ['列出三米内的物品','world.nearby'],
    ['同时开两端做联机测试','qa.session'],
    ['Save silent gameplay footage','review.clip'],
    ['我刚把鼠标挪到这里，屏幕坐标对应哪个模型','world.screen'],
    ['列出正在运行的游戏','runtime.instances']
   ]){
    const page=await find(query,{limit:1,directory:false});
    assert.equal(page.items[0]?.route,route,query);
   }
   mark(label+' short requests and ambiguous subjects preserve the intended operation');
   // Wording about inspection cannot narrow a full profile to the unrelated
   // server "read" allowlist, nor promote a specifically negated mutation.
   for(const [q,want,denied] of [
    ['只检查脚本语法','script.check','runtime.eval'],
    ['只检查UI遮挡','world.ui_audit','runtime.ui_click'],
    ['只看调用栈','debug.stack','debug.continue'],
    ['请勿执行脚本，只做语法检查','script.check','editor.eval'],
    ['只查玩家血条，不要回血','runtime.get_prop','runtime.set_prop'],
    ['不要关闭游戏，只看日志','runtime.logs','runtime.stop'],
    ['不恢复存档，只保存游戏快照','runtime.snapshot','runtime.restore'],
    ['不保存游戏快照，只恢复游戏快照','runtime.restore','runtime.snapshot'],
    ['不重启游戏就重载脚本','runtime.reload_script','runtime.launch'],
    ['Freeze gameplay without closing the window','runtime.pause','runtime.stop'],
    ['把工程用只看不改的方式开到 Godot 里','editor.launch','node.set_prop'],
    ['只读编辑器里选中的节点','workshop.state','editor.launch'],
    ['read-only editor logs','editor.logs','editor.launch'],
    ['不要暂停游戏，查看帧率','runtime.perf','runtime.pause'],
    ['别点开始游戏，只看按钮列表','runtime.ui_tree','runtime.ui_click'],
    ['恢复刚才撤销的场景修改，不要读档','editor.redo','runtime.restore'],
    ['only check GDScript syntax','script.check','runtime.eval'],
    ["don't save this scene; check unsaved changes",'editor.status','editor.save_scene']
   ]){
    const result=await find(q,{directory:false,limit:32});
    scoped(result,profile,expected);
    assert.equal(result.items[0]?.route,want,q);
    assert(!result.items.some(x=>x.route===denied),q);
    assert(!result.suggested_queries.includes(denied)&&!result.related_routes.includes(denied),q);
   }
   mark(label+' inspect-only wording retains diagnostics, mixed requests omit negated actions');
   const reference=await find(weak,{limit:32});
   assert(reference.count>1);
   let offset=0;
   const paged=[];
   do{
    const p=await find(weak,{schema:true,offset,limit:2,directory:true});
    assert.deepEqual(p.recovery,reference.recovery);
    assert.equal(p.count,reference.count);
    assert.equal(Object.hasOwn(p,'directory'),offset===0);
    assert(p.items.every(x=>x.args?.properties));
    paged.push(...p.items.map(x=>x.route));
    if(p.has_more)assert.equal(p.next_offset,offset+2);
    offset=p.next_offset;
   }while(offset!==null);
   assert.equal(new Set(paged).size,reference.count);
   assert.deepEqual(paged.slice(0,32),reference.items.map(x=>x.route));
   const beyond=await find(weak,{offset:reference.count});
   assert.deepEqual(beyond.items,[]);
   assert.equal(beyond.next_offset,null);
   assert(!Object.hasOwn(beyond,'directory'));
   mark(label+' retry ranking stays stable across pages and typed variants');
   for(const field of ['directory','stats'])for(const value of ['true','false',0,1,null,[],{enabled:true}]){
    const bad={query:weak,[field]:value};
    if(mode==='full')await c.call('project',{op:'catalog',options:bad},'INVALID_ARGUMENT');
    else await assert.rejects(c.request('tools/call',{name:'godot_find',arguments:bad}),e=>e.code===-32602);
   }
   mark(label+' non-boolean directory and stats options rejected');
  }
 });
}
async function toolsetChecks(){
 await session('full','full',async(find,c)=>{
  for(const visible of [false,true,false]){
   await c.call('toolsets',{op:'replace',groups:visible?['project','world']:['project']});
   const expected=routes((await c.request('tools/list')).tools);
   const query='world.support',page=await find(query,{directory:true});
   scoped(page,'full',expected,true);
   assert.equal(page.count,visible?1:0);
   assert.equal(page.recovery.reason,visible?'matched':'toolset_scope');
   assert.equal(JSON.stringify(page).includes(query),visible);
   const natural=await find('椅子腿没挨着地板',{directory:true});
   scoped(natural,'full',expected,true);
   assert.equal(JSON.stringify(natural).includes(query),visible);
   assert.equal(natural.items.some(x=>x.route===query),visible);
   const miss=await find(unknown);
   assert.equal(miss.recovery.reason,'toolset_scope');
   assert.deepEqual(miss.directory,page.directory);
  }
  mark('Hidden groups stay hidden across disable, enable and disable on the same connection');
 },{GP_TOOLSETS:'project'});
}
async function extensionChecks(){
 const folder=path.join(project,'mcp_tools');
 fs.mkdirSync(folder);
 fs.writeFileSync(path.join(folder,'lantern.gd'),script);
 for(const mode of ['full','search']){
  for(const profile of ['full','read']){
   await session(mode,profile,async find=>{
    const expected=routes(inventory(profile));
    if(profile==='full')expected.push(custom);
    const miss=await find(unknown);
    scoped(miss,profile,expected);
    directory(miss,expected);
    const exact=await find(custom);
    assert.equal(exact.count,profile==='full'?1:0);
    if(profile!=='full')scoped(exact,profile,expected);
   },{GP_EXTENSION_PROJECT:project});
  }
  mark(mode+' scoped extension names, no free-form project text in directory');
 }
 assert.equal(fs.readFileSync(path.join(folder,'lantern.gd'),'utf8'),script);
}

try{
 for(const mode of ['full','search'])for(const profile of ['full','read','play'])await profileChecks(mode,profile);
 await toolsetChecks();
 await extensionChecks();
 assert(!fs.existsSync(path.join(project,'.godot')));
 assert.equal(fs.readFileSync(path.join(project,'main.gd'),'utf8'),'extends Node\n');
 mark('Search did not open the editor or change the fixture');
 summary.ok=true;
}catch(e){
 summary.error={stack:e.stack,details:e.details};
 process.exitCode=1;
 console.error(e.message);
}finally{
 removeFixture(project);
 summary.finished=new Date().toISOString();
 report('fallback',summary);
 console.log('fallback',summary.ok,summary.checks.length);
}
