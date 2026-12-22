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
const env={GP_DISCOVERY:'search',GP_TOOLSETS:'',GP_PROFILE:'full'};
const c=new Client(project,env),r={ok:false,checks:[],started:new Date().toISOString()},owned=new Map();
const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},'io.modelcontextprotocol/clientInfo':{name:'test',version:'1'}};
const check=(label,value)=>{assert(value,label);r.checks.push(label)};
const tool=(name,args,client=c,modern=false)=>client.request('tools/call',{name,arguments:args,...(modern?{_meta:meta}:{})});
const find=async(query='',opts={})=>(await tool('godot_find',{query,...opts})).structuredContent;
const dispatch=async(route,args={},modern=false)=>(await tool('godot_dispatch',{route,args:{project_path:project,...args}},c,modern)).structuredContent;
const invalid=async promise=>assert.rejects(promise,e=>e.code===-32602);
const examine={
 '批量验收':'blender.compare','模型外观':'review.asset_views','动画检查':'qa.animation','怎么设置条件断点':'debug.breakpoints','读取属性':'runtime.get_prop','内存泄漏':'review.memory','模型预算':'blender.audit','模型往返':'blender.roundtrip',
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
  const spec=(await (await post('tools/list')).json()).result.tools;
  const out=await call('godot_dispatch',{route:'project.index',args:{}});
  const menu=(await call('godot_dispatch',{route:'project.catalog',args:{options:{query:'blender.send',schema:true}}})).result.structuredContent;
  check('Read-only HTTP catalog is profile-scoped',menu.profile==='read'&&menu.available===r.profiles.read&&!menu.items.some(x=>x.route==='blender.send'));
  check('Read-only HTTP search and invocation',init.ok&&spec.length===2&&spec.every(t=>t.annotations.readOnlyHint)&&out.result.structuredContent.ok);
  for(const q of [{route:'project.batch',args:{}},{route:'project.index',args:{op:'batch'}},{route:'project.index',args:{project_path:path.dirname(project)}},{route:'project.index',args:{report_path:path.join(project,'deny.json')}}]){
   const d=await call('godot_dispatch',q);assert.equal(d.error?.code,-32602);
  }
  check('HTTP bound project and authorization preserved',!fs.existsSync(path.join(project,'deny.json')));
 }finally{child.stdin.end();await done}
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
    if(item.op)assert.equal(item.args.properties.op.const,item.op);
    assert(Array.isArray(item.args.required));
    seen.push(item.route);
   }
  }while(offset!=null);
  r.profiles[profile]=seen.length;
  check('Address every advertised '+profile+' operation exactly once',new Set(seen).size===seen.length&&JSON.stringify(seen.sort())===JSON.stringify(expected.sort()));
 }
 r.rank=[];
 for(const [query,want]of Object.entries(examine)){
  const results=await find(query,{limit:5});
  r.rank.push({query,want,top:results.items.map(t=>t.route),rank:results.items.findIndex(t=>t.route===want)+1});
 }
 r.hits=r.rank.filter(x=>x.rank===1).length;
 r.top3=r.rank.filter(x=>x.rank>0&&x.rank<=3).length;
 check('Bilingual search returns the intended item in the first three',r.top3===r.rank.length);
 const schema=(await find('runtime.get_prop',{schema:true,limit:1})).items[0].args;
 check('Exact argument hints omit unrelated fields',schema.required.includes('path')&&schema.required.includes('prop')&&!schema.properties.seed&&schema.properties.instance);
 const ask=new Client(project,{...env,GP_DISCOVERY:'full'});
 try{
  await ask.init();
  const catalog=(query,extra={},expected)=>ask.call('project',{op:'catalog',options:{query,schema:true,...extra}},expected);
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
  const visible=(await tool('godot_dispatch',{route:'project.catalog',args:{options:{query:'project.batch',schema:true}}},readOnly)).structuredContent;
  check('Catalog dispatch inherits read-only profile',visible.profile==='read'&&visible.available===r.profiles.read&&!visible.items.some(t=>t.route==='project.batch'));
  check('Read profile hides all writes',!findRO.items.some(t=>t.route==='project.batch')&&findRO.available===r.profiles.read);
  await invalid(tool('godot_dispatch',{route:'runtime.eval',args:{}},readOnly));
  const deny=(await tool('godot_dispatch',{route:'runtime.get_prop',args:{...read,prop:'token'}},readOnly)).structuredContent;
  check('Original per-argument restrictions still apply',!deny.ok&&deny.errorCode==='FORBIDDEN');
 }finally{await readOnly.close()}
 await http();
 r.ok=true;
}catch(e){r.error={stack:e.stack,details:e.details};console.error(r.rank?.filter(x=>x.rank!==1),e.message);process.exitCode=1}
finally{await stopOwned(project,owned);await c.close();r.finished=new Date().toISOString();report('search',r);removeFixture(project);console.log(r.ok,r.checks.length,r.hits,r.top3,r.bytes)}
