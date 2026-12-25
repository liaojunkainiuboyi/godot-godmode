// Optional compact mode covers the same operations, with the original authorization checks.
import fs from 'node:fs';
import path from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {root,install} from '../lib/config.mjs';
import {Client,fixture,report,removeFixture,stopOwned} from './testkit.mjs';
import {inventory} from '../lib/access.mjs';
import {tools} from '../lib/toolbox.mjs';
import {compact} from '../lib/discovery.mjs';
const project=fixture('extends Node\nvar value:=812\n');
const env={GP_DISCOVERY:'search',GP_TOOLSETS:'',GP_PROFILE:'full',GP_SEARCH_METRICS:'memory'};
const c=new Client(project,env),r={ok:false,checks:[],started:new Date().toISOString()},owned=new Map();
const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'test',version:'1'}};
const check=(label,value)=>{assert(value,label);r.checks.push(label)};
const tool=(name,args,client=c,modern=false)=>client.request('tools/call',{name,arguments:args,...(modern?{_meta:meta}:{})});
const find=async(query='',opts={})=>(await tool('godot_find',{query,...opts})).structuredContent;
const dispatch=async(route,args={},modern=false)=>(await tool('godot_dispatch',{route,args:{project_path:project,...args}},c,modern)).structuredContent;
const invalid=async promise=>assert.rejects(promise,e=>e.code===-32602);
const examine={
 '批量验收':'blender.compare','模型外观':'review.asset_views','动画检查':'qa.animation','怎么设置条件断点':'debug.breakpoints','读取属性':'runtime.get_prop','内存泄漏':'review.memory','医院模型预算':'blender.audit','模型往返':'blender.roundtrip',
 '多人联机测试':'qa.session','脚本检查':'script.check','运行项目':'runtime.launch','时间倍率':'runtime.timescale','音频波形':'review.waveform','离线文档':'project.docs',
 '视频':'review.movie','回放':'runtime.replay','骨骼动画检查':'qa.animation','如何恢复快照':'runtime.restore','断开信号':'signal.disconnect','三维寻路':'world.route',
 'shader':'review.shader','runtime.launch':'runtime.launch','2d route':'world.route2d','frame step':'runtime.step','get prop':'runtime.get_prop','asset budget':'blender.audit',
 'breakpoint':'debug.breakpoints','waveform':'review.waveform','world.observe':'world.observe','leak':'review.memory','command doctor':'doctor','multiplayer':'qa.multiplayer'
};
async function http(){
 const portable=process.env.GP_TEST_HOST;
 const key=randomBytes(32).toString('hex');
 const processArgs=portable?['http']: [path.join(root,'bin','godot-pipeline-http.mjs')];
 const child=spawn(portable||process.execPath,[...processArgs,'--profile','read','--project-path',project],{windowsHide:true,env:{...process.env,...env,GP_HTTP_BEARER:key,GP_EXIT_ON_STDIN_CLOSE:'1'},stdio:['pipe','pipe','inherit']});
 const done=once(child,'exit');
 try{
  const reader=createInterface({input:child.stdout});
  const {url}=JSON.parse((await Promise.race([once(reader,'line'),done.then(()=>{throw Error('HTTP launch failed')})]))[0]);
  const headers={authorization:'Bearer '+key,'content-type':'application/json',accept:'application/json, text/event-stream'};
  let id=0;
  const post=(method,params={})=>fetch(url,{method:'POST',headers,body:JSON.stringify({jsonrpc:'2.0',method,params,id:++id}),signal:AbortSignal.timeout(9000)});
  const init=await post('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'search',version:'1'},capabilities:{}});
  headers['mcp-session-id']=init.headers.get('mcp-session-id');headers['mcp-protocol-version']='2025-11-25';
  const call=async(name,args)=>(await post('tools/call',{name,arguments:args})).json();
  const welcome=(await init.json()).result;
  check('Compact HTTP instructions and guides',welcome.instructions.includes('godot_find')&&welcome.capabilities.resources);
  const spec=(await (await post('tools/list')).json()).result.tools;
  const out=await call('godot_dispatch',{route:'project.index',args:{}});
  const menu=(await call('godot_dispatch',{route:'project.catalog',args:{options:{query:'blender.send',schema:true}}})).result.structuredContent;
  check('Read-only HTTP catalog is profile-scoped',menu.profile==='read'&&menu.available===r.profiles.read&&!menu.items.some(x=>x.route==='blender.send'));
  const browser=(await call('godot_find',{query:'',limit:1})).result.structuredContent;
  const grouped=(await call('godot_dispatch',{route:'project.catalog',args:{}})).result.structuredContent.options;
  check('HTTP route index and group view agree with read-only scope',browser.search_revision===4&&
   browser.route_index.length===r.profiles.read&&browser.route_index.includes('runtime.perf')&&
   !browser.route_index.includes('project.batch')&&!!grouped.project.inspect&&!grouped.project.batch&&!grouped.blender);
  check('Read-only HTTP search and invocation',init.ok&&spec.length===2&&spec.every(t=>t.annotations.readOnlyHint)&&out.result.structuredContent.ok);
  for(const q of [{route:'project.batch',args:{}},{route:'project.index',args:{op:'batch'}},{route:'project.index',args:{project_path:path.dirname(project)}},{route:'project.index',args:{report_path:path.join(project,'deny.json')}}]){
   const d=await call('godot_dispatch',q);assert.equal(d.error?.code,-32602);
  }
  check('HTTP bound project and authorization preserved',!fs.existsSync(path.join(project,'deny.json')));
  const counts=async()=> (await call('godot_find',{query:'',directory:false,limit:1,stats:true})).result.structuredContent.quality;
  const firstSession=headers['mcp-session-id'];
  const observed=await counts();
  delete headers['mcp-session-id'];
  const second=await post('initialize',{protocolVersion:'2025-11-25',clientInfo:{name:'other',version:'1'},capabilities:{}});
  headers['mcp-session-id']=second.headers.get('mcp-session-id');
  assert.notEqual(headers['mcp-session-id'],firstSession);
  const fresh=await counts();
  headers['mcp-session-id']=firstSession;
  check('HTTP search counters are session-local across find and catalog dispatch',
    observed.queries===1&&fresh.queries===0&&(await counts()).queries===1);
 }finally{child.stdin.end();await done}
}
async function metrics(mode,enabled){
 const peer=new Client(project,{...env,GP_DISCOVERY:mode,GP_SEARCH_METRICS:enabled?'memory':'off'});
 try{
  await peer.init();
  const search=async(options,modern=false)=>{
   const name=mode==='search'?'godot_find':'godot_project';
   const args=mode==='search'?options:{project_path:project,op:'catalog',options};
   return (await tool(name,args,peer,modern)).structuredContent;
  };
  const snapshot={query:'',limit:1,stats:true,directory:false};
  const secret='zqxvvqlajrprivatefixture';
  const first=await search({query:secret});
  assert(!Object.hasOwn(first,'quality'));
  await search({query:'runtime.perf',limit:1});
  await search({query:'runtime.perf',limit:1,offset:1});
  const local=(await search(snapshot)).quality;
  const modern=(await search(snapshot,true)).quality;
  if(!enabled){
   assert.deepEqual(local,{mode:'off'});
   assert.deepEqual(modern,{mode:'off'});
  }else{
   assert.equal(local.mode,'session');
   assert.equal(local.queries,2);
   assert.equal(local.initial_empty,1);
   assert.equal(local.retries,1);
   assert.equal(local.weak_language.en,1);
   assert.deepEqual(local.weak_categories,{unmatched:1});
   assert.equal(modern.mode,'request');
   assert.equal(modern.queries,0);
   assert(!JSON.stringify(local).includes(secret));
   assert.deepEqual((await search(snapshot)).quality,local);
  }
  check(mode+' quality counters '+(enabled?'exclude pages and isolate stateless requests':'can be disabled'),true);
 }finally{await peer.close()}
}
try{
 install({project_path:project});
 await c.init();
 const manifest=(await c.request('tools/list')).tools;
 r.bytes=Buffer.byteLength(JSON.stringify(manifest));r.default_bytes=Buffer.byteLength(JSON.stringify(inventory()));
 check('Opt-in two-tool manifest under 1.5 KiB',r.bytes<1536&&manifest.length===2&&manifest[0].annotations.readOnlyHint&&!manifest[1].annotations.readOnlyHint&&manifest[1].annotations.destructiveHint);
 r.profiles={};
 for(const profile of ['full','read','play']){
  const a=compact(profile),allowed=inventory(profile);
  const expected=allowed.flatMap(t=>(t.inputSchema.properties.op?.enum??[undefined]).map(op=>tools.get(t.name).route({op})));
  const seen=[];
  let offset=0;
  do{
   const response=a.resolve('godot_find',{offset,limit:32,schema:true}).answer;
   offset=response.next_offset;
   for(const item of response.items){
    const t=a.resolve('godot_dispatch',{route:item.route,args:{}});
    assert.equal(t.name,item.tool);
    assert.equal(tools.get(t.name).route(t.args),item.route);
    if(item.op){
     assert.equal(item.args.properties.op.const,item.op);
     for(const query of [item.tool+'.'+item.op,item.tool+' op='+item.op,item.tool.slice(6)+'/'+item.op]){
      const lookup=a.find({query,limit:1});
      assert.equal(lookup.items[0]?.route,item.route,query);
      assert.equal(lookup.confidence,'exact',query);
     }
    }
    assert(Array.isArray(item.args.required));
    seen.push(item.route);
   }
  }while(offset!=null);
  r.profiles[profile]=seen.length;
  check('Address every advertised '+profile+' operation exactly once',new Set(seen).size===seen.length&&JSON.stringify(seen.sort())===JSON.stringify(expected.sort()));
  if(profile!=='full'){
   for(const query of ['改玩家速度','写入编辑器节点属性','给角色设置血量']){
    const result=a.find({query});
    assert(['none','low'].includes(result.confidence)&&result.fallback_used&&result.browse?.query==='',query);
    assert.deepEqual(result.route_index,a.find({query:'',limit:1}).route_index);
    assert(!JSON.stringify(result).includes('set_prop'),query);
   }
   check('Unavailable writes do not endorse readable neighbours in '+profile,a.find({query:'读玩家血量'}).items[0]?.route==='runtime.get_prop');
  }
 }
 r.rank=[];
 for(const [query,want]of Object.entries(examine)){
  const results=await find(query,{limit:5});
  r.rank.push({query,want,top:results.items.map(t=>t.route),rank:results.items.findIndex(t=>t.route===want)+1});
 }
 r.hits=r.rank.filter(x=>x.rank===1).length;
 r.top3=r.rank.filter(x=>x.rank>0&&x.rank<=3).length;
 check('Bilingual search returns the intended item in the first three',r.top3===r.rank.length);
 // Opposite actions share most of their vocabulary. A wrong top hit here can
 // encourage a write when the client only meant to inspect or restore.
 const directions=[
  ['保存游戏快照','runtime.snapshot'],['恢复游戏快照','runtime.restore'],['删除游戏快照','runtime.drop_snapshot'],
  ['启动游戏进程','runtime.launch'],['暂停游戏进程','runtime.pause'],['关闭游戏进程','runtime.stop'],
  ['开始记录玩家输入','runtime.record_start'],['结束记录玩家输入','runtime.record_stop'],
  ['连接信号','signal.connect'],['断开信号','signal.disconnect'],
  ['查看接入的安卓真机','build.devices'],['安装 APK 到手机','build.deploy'],
  ['查询游戏PID','runtime.status'],['查看所有游戏PID','runtime.instances'],
  ['执行跨文件符号重命名','lsp.rename'],['查一下装了哪些 Godot 引擎','project.engines'],
  ['删一个游戏存档','runtime.drop_snapshot'],['设置游戏速度','runtime.timescale'],
  ['改玩家速度','runtime.set_prop'],['读游戏节点当前属性','runtime.get_prop'],
  ['写编辑器节点位置','node.set_prop'],['查看修改后的节点属性','node.get'],
  ['只看玩家坐标不要改','runtime.get_prop'],['查询节点属性，不要写入','node.get'],
  ['Add an Area2D under the player','node.create'],['What events can this node emit?','signal.list'],
  ['Cancel the signal subscription','runtime.unwatch_signal'],['List active game clients','runtime.instances'],
  ['Replace multiple resource IDs','project.uid_batch'],['Compare engine methods across versions','project.api_diff'],
  ['现在游戏还有几个窗口开着','runtime.instances'],['往前走三帧','runtime.step'],
  ['从暂停状态再跑10帧','runtime.step'],['step until player landed','runtime.step_until'],
  ['采样游戏 100 帧','runtime.profile'],['运行到第三帧截图','runtime.capture'],
  ['从 Blender 发送模型到 Godot','blender.send'],['从 Godot 发送模型到 Blender','blender.receive'],
  ['Blender to Godot','blender.send'],['Godot to Blender','blender.receive']
 ];
 r.directions=[];
 for(const [query,want] of directions){
  const candidate=(await find(query,{limit:1})).items[0];
  r.directions.push({query,want,first:candidate?.route,confidence:candidate?.confidence});
 }
 check('Opposite actions have the correct first result',r.directions.every(row=>row.first===row.want));
 check('Editor windows and animation timelines stay separate from game processes and physics',
   (await find('列出 Godot 编辑器窗口')).items[0]?.route!=='runtime.instances'&&
   (await find('跳到动画第5帧')).items[0]?.route!=='runtime.step');
 const rare=await find('𠀀帮我');
 check('Non-BMP Han followed by filler remains a valid search',rare.ok&&rare.available===r.profiles.full);
 const typed=await find('Node3D.global_position'),short=await find('creat nde');
 check('Class-member notation is an API lookup hint only',
   typed.confidence==='low'&&typed.items[0]?.route==='project.docs'&&typed.items.every(x=>x.route.startsWith('project.')));
 check('A truncated noun needs context and remains tentative',
   short.items[0]?.route==='node.create'&&short.confidence==='low'&&short.fallback_used&&(await find('nde')).count===0);
 check('Weak first page carries the full visible index once',
    short.route_index?.length===r.profiles.full&&!Object.hasOwn(await find('creat nde',{schema:true}),'route_index')&&
    !Object.hasOwn(await find('creat nde',{offset:1}),'route_index')&&!Object.hasOwn(await find('runtime.get_prop'),'route_index'));
 const schema=(await find('runtime.get_prop',{schema:true,limit:1})).items[0].args;
 check('Exact argument hints omit unrelated fields',schema.required.includes('path')&&schema.required.includes('prop')&&!schema.properties.seed&&schema.properties.instance);
 const ask=new Client(project,{...env,GP_DISCOVERY:'full'});
 try{
  await ask.init();
  const catalog=(query,extra={},expected)=>ask.call('project',{op:'catalog',options:{query,schema:true,...extra}},expected);
  const all=await catalog('',{schema:false,limit:1});
  const index=(await tool('godot_find',{query:'',limit:1},c,true)).structuredContent;
  assert.deepEqual(index.route_index,all.route_index);
  check('Full and compact discovery expose the same compact index',all.search_revision===4&&
    all.items.length===1&&all.route_index.length===r.profiles.full&&all.has_more&&all.next_offset===1);
  for(const query of ['创建一个节点','保存当前场景','哪个脚本最耗时','查看FPS','热更新','pathfinding','screeenshot','zzqvx321zz']){
    const standard=await catalog(query,{limit:3}),compactPage=await find(query,{schema:true,limit:3});
    const {version,elapsed,...page}=standard;
    assert.deepEqual(page,compactPage,query);
  }
  check('Search metadata, arguments, typo and fallback are identical across modes',true);
  const save=(await catalog('editor.save_scene',{limit:1})).items[0];
  check('Exact results preserve tool operation aliases',save.tool==='godot_editor_mutate_node'&&
    save.op==='save'&&save.args.properties.op.const==='save'&&save.confidence==='exact');
  for(const query of ['editor.save','godot_editor_mutate_node.save','editor_mutate_node:save','godot_editor_mutate_node op=save']){
   assert.equal((await catalog(query,{limit:1})).items[0]?.route,'editor.save_scene');
  }
  await invalid(tool('godot_dispatch',{route:'godot_editor_mutate_node.save',args:{project_path:project}}));
  check('Tool aliases are for search only',true);
  const requests=[
   ['我想看看游戏有哪些报错','runtime.logs'],['这张地图有哪些场景节点','scene.tree'],['查一下项目启动场景','project.discover'],
   ['检查场景物件是否悬空','world.support'],['想让两个实例同步推进','qa.lockstep'],['生成一个碰撞体','workshop.install_asset'],
   ['看一下脚本语法错误','script.check'],['哪些资源引用丢失','project.audit'],['开门交互测试','qa.explore'],
   ['展开嵌套场景','project.inspect'],['找出场景里所有嵌套实例','project.inspect'],['GLB 子节点顺序','blender.compare'],['expand_instances','project.inspect'],
   ['project metadata','project.discover'],['trace compare','qa.compare_trace'],['asset batch compare','blender.compare']
  ];
  r.context=[];
  for(const [query,want]of requests){
   const answer=await catalog(query,{limit:3});
   const candidates=answer.items.map(x=>x.route);
   r.context.push({query,want,candidates,rank:candidates.indexOf(want)+1});
  }
  check('Contextual queries through the normal MCP catalog',r.context.every(x=>x.rank>=1&&x.rank<=3));
  let offset=0,typed=[];
  do{
   const result=await catalog('',{limit:24,offset});
   for(const item of result.items){
    const props=item.args.properties;
    if(props.options){
     assert(!props.idempotency_key);
     if(props.options.properties||props.options.oneOf||props.options.anyOf)typed.push(item.route);
    }
   }
   offset=result.next_offset;
  }while(offset!==null);
  r.typed=typed;
  check('Composite hints omit unsupported retry keys',typed.length>=20&&typed.includes('world.observe'));
  const batch=(await catalog('blender.compare',{limit:1})).items[0];
  const data=batch.args.properties.options.oneOf[1].properties;
  check('Batched validation has nested JSON schemas',data.pairs.maxItems===100&&data.pose_check.properties.samples.maximum===601&&data.appearance_checks.items.properties.views.maxItems===12);
  const ins=(await catalog('project.inspect',{limit:1})).items[0].args.properties.options.properties;
  check('Instance expansion and order policies in discovery',ins.expand_instances.type==='boolean'&&ins.offset.maximum===75000&&data.hierarchy.enum.join()==='report,paths,ordered');
  const q=(await catalog('主场景',{limit:1})).items[0];
  const invoked=await ask.call(q.tool.slice(6),{op:q.op,options:{depth:0}});
  check('Followed a Chinese search with a real project query',invoked.items[0].title==='Pipeline Lab'&&invoked.items[0].main==='res://main.tscn');
  await catalog('任意',{limit:33},'INVALID_ARGUMENT');
  await catalog('属性',{group:'qa'},'INVALID_ARGUMENT');
  check('Ambiguous filters and oversized pages refused',true);
 }finally{await ask.close()}
 const id='compact1';
 const launch=await dispatch('runtime.launch',{instance:id,wait:true,headless:true,start_paused:true,timeout:45000});
 if(launch.pid&&!launch.reused)owned.set(id,launch.pid);
 check('Real launch via dispatched route',launch.ok&&launch.ready&&launch.paused);
 check('R4 suggests checks after launch',launch.recommended_next?.includes('runtime.status'));
 const read={instance:id,path:'/root/Main',prop:'value'};
 check('Read the intended live instance',(await dispatch('runtime.get_prop',read)).value===812);
 check('Modern stateless call uses the same scoped route',(await dispatch('runtime.get_prop',read,true)).value===812);
 const write=await dispatch('runtime.set_prop',{...read,value:913});
 check('Explicit write in full profile rechecked at runtime',write.ok&&(await dispatch('runtime.get_prop',read)).value===913);
 await invalid(tool('godot_runtime_inspect',{...read,op:'get_prop'}));
 await invalid(tool('godot_dispatch',{route:'runtime.get_prop',args:{op:'eval'}}));
 await invalid(tool('godot_dispatch',{route:'toString',args:{}}));
 await invalid(tool('godot_find',{limit:1000}));
 check('Unlisted calls, mismatched operations and invalid searches refused',true);
 const stop=await dispatch('runtime.stop',{instance:id});
 check('Clean runtime shutdown',stop.stopped&&!stop.forced);owned.delete(id);
 const readOnly=new Client(project,{...env,GP_PROFILE:'read'});
 try{
  await readOnly.init();
  const findRO=(await tool('godot_find',{query:'project.batch'},readOnly)).structuredContent;
  for(const query of ['godot_project.batch','godot_runtime_inspect op=set_prop','工具名：runtime.set_prop','route: project.batch','godot_custom_missing','godot_editor_eval','runtime/set_prop']){
   const hidden=(await tool('godot_find',{query},readOnly)).structuredContent;
   assert.equal(hidden.count,0);
   assert(!hidden.route_index.includes('project.batch')&&!hidden.route_index.includes('runtime.set_prop'));
  }
  check('Restricted class lookup cannot suggest unavailable API routes',
   (await tool('godot_find',{query:'Node3D.global_position'},readOnly)).structuredContent.count===0);
  const visible=(await tool('godot_dispatch',{route:'project.catalog',args:{options:{query:'project.batch',schema:true}}},readOnly)).structuredContent;
  check('Catalog dispatch inherits read-only profile',visible.profile==='read'&&visible.available===r.profiles.read&&!visible.items.some(t=>t.route==='project.batch'));
  check('Read profile hides all writes',!findRO.items.some(t=>t.route==='project.batch')&&findRO.available===r.profiles.read);
  await invalid(tool('godot_dispatch',{route:'runtime.eval',args:{}},readOnly));
  const deny=(await tool('godot_dispatch',{route:'runtime.get_prop',args:{...read,prop:'token'}},readOnly)).structuredContent;
  check('Original per-argument restrictions still apply',!deny.ok&&deny.errorCode==='FORBIDDEN');
 }finally{await readOnly.close()}
 await http();
 for(const mode of ['full','search'])for(const enabled of [true,false])await metrics(mode,enabled);
 r.ok=true;
}catch(e){r.error={stack:e.stack,details:e.details};console.error(r.rank?.filter(x=>x.rank!==1),e.message);process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();r.finished=new Date().toISOString();report('search',r);removeFixture(project);console.log(r.ok,r.checks.length,r.hits,r.top3,r.bytes)}
