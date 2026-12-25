// Offline, deterministic relevance checks. No engine, project or external service.
//   node tests/verify_search_quality.mjs [--report]   -> tests/out/search_quality.json
//   node tests/verify_search_quality.mjs --json       -> machine-readable stdout
//   node tests/verify_search_quality.mjs --baseline   -> original implementation only
// Do not train the term index on this corpus. Score exact names, user regressions,
// misspellings and out-of-scope requests separately from natural-language recall.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {atomic} from '../lib/config.mjs';

const flags=new Set(process.argv.slice(2));
for(const flag of flags)assert(['--baseline','--json','--report'].includes(flag),'Unknown argument '+flag);
const baseline=flags.has('--baseline');
const json=flags.has('--json');
const name='search_quality'+(baseline?'_baseline':'');
const url=file=>new URL(file,import.meta.url);
const sha=text=>createHash('sha256').update(text).digest('hex');
const labels=['short_zh','conversational_zh','en','technical','alternate'];

// A route per target, with no alternative-credit shortcuts for plausible neighbors.
const regressions={
 'node.create':['创建一个节点','新建一个节点','创建节点','新建节点','create a node','add node'],
 'runtime.perf':['查看FPS','查看帧率','FPS','get fps','performance','检查一下现在的游戏帧率'],
 'world.overlap':['角色卡在墙里了','角色卡墙','检测穿模','检查墙体碰撞'],
 'world.route':['玩家走不到目标点','人物走不过去','NPC寻路','pathfinding'],
 'workshop.paint':['画瓦片地图','绘制地图'],
 'editor.save_scene':['保存当前场景','保存场景','save current scene'],
 'runtime.reload_script':['热更新','脚本热更新','不重启游戏让修改过的脚本生效','热重载','hot reload','hot reload script'],
 'runtime.timescale':['让游戏慢动作播放','时间缩放','slow motion'],
 'review.functions':['哪个脚本最耗时','脚本耗时','函数耗时'],
 'runtime.ui_click':['点击开始游戏按钮'],
 'world.ui_audit':['按钮点不了','按钮被挡住了','按钮遮挡'],
 'runtime.capture':['截一张游戏画面','screenshot'],
 'runtime.profile':['游戏卡顿'],
 'review.memory':['看下内存是不是一直涨'],
 'script.check':['检查脚本语法'],
 'project.impact':['删除这个资源会影响到哪些场景'],
 'debug.breakpoints':['断点']
};
const misspellings={
 'runtime.capture':['screeenshot','game screnshot'],
 'debug.breakpoints':['breakpiont','set breakpont'],
 'runtime.reload_script':['hot relaod','reload scrpit'],
 'runtime.perf':['perfomance','peformance'],
 'world.route':['pathfindng','pathfindign'],
 'review.shader':['comiple shader','shdaer compilation'],
 'node.create':['craete node','creat node'],
 'editor.save_scene':['save sceen','svae scene'],
 'review.memory':['memroy leak','memory laek'],
 'runtime.pause':['pasue game','pause gaem']
};
// Half are generic non-capabilities, half contain distracting game-development
// vocabulary (files, scenes, FPS, memory, editor, etc.) in other contexts.
const unrelated=[
 '今天气温几度','明天早上会下雨吗','番茄鸡蛋怎么炒','帮我选个靠窗座位','明天美元汇率','翻译一首唐诗','给新生儿起名','高铁票退票规则',
 '洗衣机如何清理','解释光合作用','给猫咪买个窝','写个节日贺卡','帮我查国际区号','谁发现了青霉素','定一个周末旅行计划','推荐几本历史书',
 '烘焙面包需要多久','一公顷有多少平方米','如何挑选牛油果','给我一个填字游戏谜面','古希腊的地理位置','地球和月球相距多远','京剧有哪些流派','写一封请假信',
 '请介绍故宫','weather forecast for tomorrow','find a hotel in Spain','how to make a cup of coffee','write a resignation letter','translate this into Spanish',
 'what is photosynthesis','train tickets to Shanghai','recommend a jazz album','calculate the circumference of a circle','book a table for tonight','is the bank open',
 'convert kilograms to pounds','give me a vegetarian recipe','how old is the moon','who invented the telephone','what time is sunset','cancel my taxi ride',
 'how to water orchids','price of a return flight','write a wedding toast','find a dentist','what is the capital of Italy','explain the tides',
 'a good running shoe for winter','where is the nearest station',
 '手机系统热更新是什么意思','飞机的导航信号为什么会受干扰','最近公交车站离我多远','查看快递配送状态','电脑内存条该选什么容量','浏览器插件商城在哪','世界杯回放在哪看','帮我分析财务报表',
 '如何制作网页表单','电影场景拍摄地点','家具安装说明书','帮我在手机上设置闹钟','路由器连接不上宽带','哪种打印机支持双面打印','鼠标电池怎么换','谁写了这个电影脚本',
 '胶片相机的光圈如何设置','声卡驱动安装失败','电梯按键没反应怎么办','银行卡交易记录怎么下载','录音设备的麦克风推荐','空调遥控器怎么重置','我想预订一个会议室','查看列车时刻表',
 '画一张公交线路图','best FPS games to buy','find a video editor for my phone','paper size for printing a map','read my email inbox','show the order status for my laptop',
 'how to write a movie script','explain the memory palace technique','create a folder in Google Drive','how much camera gear can I take on a plane','where can I play tennis','English grammar check for my essay',
 'what is a solar energy system','find an audio book for children','book a flight with a stop in Tokyo','top news stories this morning','a recipe for bread','build a wooden desk',
 'plot population growth on a map','turn on my living room lights','get a hotel room with a sea view','how to update a phone app','best way to remove paint from jeans','make a list of lunch options',
 'compare train fares in Canada','time zone in New York'
];

function parseCorpus(raw,expected){
 const rows=raw.replace(/^\uFEFF/,'').split(/\r?\n/).filter(s=>s&&!s.startsWith('#')).map(s=>s.split('\t'));
 const unique=new Set(),cases=[];
 assert.deepEqual(rows.map(r=>r[0]).sort(),[...expected].sort(),'One corpus row per registered operation');
 for(const [route,...queries] of rows){
  assert.equal(queries.length,labels.length,'Incorrect case count for '+route);
  for(const [i,query] of queries.entries()){
   const key=query.normalize('NFKC').trim().toLowerCase();
   assert(key&&!unique.has(key)&&!expected.has(key)&&key.length<=160,'Invalid, duplicate or exact query '+query);
   unique.add(key);
   cases.push({route,query,style:labels[i]});
  }
 }
 return cases;
}
const expand=group=>Object.entries(group).flatMap(([route,terms])=>terms.map(query=>({route,query})));
const high=confidence=>confidence==='high'||confidence==='exact';
const top=(row,k)=>row.rank!==null&&row.rank<=k;
const summarize=rows=>({
 total:rows.length,
 ...Object.fromEntries([1,3,6,10].map(k=>['top'+k,rows.filter(x=>top(x,k)).length])),
 empty:rows.filter(r=>!r.count).length,
 high_wrong:rows.filter(r=>high(r.confidence)&&!top(r,1)).length
});
const groupBy=(rows,key)=>Object.fromEntries(Object.entries(Object.groupBy(rows,key)).map(([label,list])=>[label,summarize(list)]));

// Compute the expected surface independently of the discovery index. Scope
// checks include suggestions, related routes, paging and no-match recovery.
function engine(profile,compact,inventory,tools,all){
 const specs=inventory(profile);
 const table=new Map();
 for(const spec of specs){
  for(const op of spec.inputSchema.properties.op?.enum??[undefined]){
   const route=tools.get(spec.name).route({op});
   assert(route&&!table.has(route),'Invalid registry entry '+route);
   table.set(route,{tool:spec.name,op});
  }
 }
 const start=performance.now();
 const api=compact(profile,specs);
 const stats={available:table.size,build_ms:+(performance.now()-start).toFixed(3),queries:0,exact:0,blocked:0};
 const denied=new Set([...all].filter(route=>!table.has(route)));
 function validate(result,args){
  const {items,next_offset:next,count,available}=result;
  const {offset=0,limit,query=''}=args;
  const msg=profile+' / '+query+' / '+offset;
  assert.equal(result.ok,true,msg);
  assert.equal(result.profile,profile,msg);
  assert.equal(available,table.size,msg);
  assert(Number.isInteger(count)&&count>=0&&count<=available,msg);
  assert.equal(items.length,Math.min(limit??items.length,Math.max(0,count-offset)),msg);
  assert.equal(next,offset+items.length<count?offset+items.length:null,msg);
  assert.equal(new Set(items.map(item=>item.route)).size,items.length,msg);
  for(const item of items){
   assert(table.has(item.route),'Unauthorized result '+item.route+' in '+msg);
   const {tool,op}=table.get(item.route);
   assert.equal(item.tool,tool,msg);
   assert.equal(item.op,op,msg);
   if(args.schema){
    assert(item.args?.properties,msg);
    if(op)assert.equal(item.args.properties.op.const,op,msg);
   }
   if(!baseline)assert(Array.isArray(item.matched_terms)&&item.matched_terms.every(t=>typeof t==='string'),msg+' matched_terms');
  }
  if(baseline)return;
  assert.equal(result.search_revision,3,msg);
  assert(['exact','high','medium','low','none','browse'].includes(result.confidence),msg+' confidence');
  assert.equal(typeof result.fallback_used,'boolean',msg+' fallback_used');
  assert.equal(result.has_more,next!==null,msg+' has_more');
  assert(Array.isArray(result.suggested_queries)&&result.suggested_queries.every(s=>typeof s==='string'),msg+' suggested_queries');
  assert(Array.isArray(result.related_routes),msg+' related_routes');
  for(const route of result.related_routes)assert(table.has(route),'Unauthorized related route '+route+' in '+msg);
  for(const suggestion of result.suggested_queries){
   for(const token of suggestion.toLowerCase().match(/[a-z][a-z_0-9]*(?:\.[a-z_0-9]+)?/g)??[]){
    assert(!denied.has(token),'Unauthorized suggestion '+token+' in '+msg);
   }
  }
  if(!query.trim())assert.equal(result.confidence,'browse',msg);
  if(!count)assert.equal(result.confidence,'none',msg);
  if(result.route_index!==undefined||!count||(!query.trim()&&!offset&&!args.schema)){
   assert(Array.isArray(result.route_index),msg+' missing route_index');
   assert.deepEqual([...result.route_index].sort(),[...table.keys()].sort(),msg+' scoped route_index');
  }
 }
 function find(args,timings){
  const start=performance.now();
  const result=api.find(args);
  if(timings)timings.push(performance.now()-start);
  stats.queries++;
  validate(result,args);
  return result;
 }
 function pages(query,limit,schema){
  let offset=0,total;
  const routes=[];
  do{
   const page=find({query,offset,limit,schema});
   total??=page.count;
   assert.equal(page.count,total);
   for(const {route} of page.items)routes.push(route);
   offset=page.next_offset;
   assert(offset===null||offset===routes.length&&offset<=table.size);
  }while(offset!==null);
  assert.equal(routes.length,total);
  assert.equal(new Set(routes).size,total);
  return routes;
 }
 function verify(){
  const catalog=pages('',7,false);
  assert.deepEqual([...catalog].sort(),[...table.keys()].sort());
  assert.deepEqual(pages('',32,true),catalog);
  for(const query of ['runtime','场景','信号','qzxvtnpjlqk']){
   assert.deepEqual(pages(query,5,false),pages(query,13,true),'Different ordering '+query);
  }
  for(const route of all){
   const answer=find({query:route,schema:true,limit:1});
   if(table.has(route)){
    assert.equal(answer.items[0]?.route,route);
    if(!baseline)assert.equal(answer.confidence,'exact',route);
    const target=api.resolve('godot_dispatch',{route,args:{}});
    assert.equal(tools.get(target.name).route(target.args),route);
    stats.exact++;
   }else{
    assert.throws(()=>api.resolve('godot_dispatch',{route,args:{}}),{errorCode:'INVALID_ARGUMENT'});
    stats.blocked++;
   }
  }
  for(const args of [{query:'a'.repeat(161)},{query:42},{limit:0},{limit:33},{offset:-1},{offset:1.5},{schema:'true'},{op:'launch'}]){
   assert.throws(()=>api.find(args),{errorCode:'INVALID_ARGUMENT'});
  }
 }
 return {table,find,stats,verify};
}

function measure(cases,ctx,timings){
 return cases.map(({route,query,style})=>{
  if(route)assert(ctx.table.has(route),'Unknown expected route '+route);
  const answer=ctx.find({query,limit:10},timings);
  const candidates=answer.items.map(i=>i.route);
  // rank=null explicitly means no hit in the top ten, not necessarily unavailable.
  const rank=(candidates.indexOf(route)+1)||null;
  return {query,route,style,rank,count:answer.count,confidence:answer.confidence,
   fallback:answer.fallback_used,first:candidates[0]??null,
   ...(rank!==1?{candidates}:{})};
 });
}

function score(rows){
 const confident=rows.filter(row=>high(row.confidence));
 const correct=confident.filter(row=>top(row,1)).length;
 return {
  natural:summarize(rows),
  confidence_quality:baseline?null:{
   total:rows.length,high_or_exact:confident.length,coverage:confident.length/rows.length,
   correct_top1:correct,precision:confident.length?correct/confident.length:null
  },
  by_style:groupBy(rows,row=>row.style),
  by_group:groupBy(rows,row=>row.route.split('.')[0]),
  by_confidence:groupBy(rows,row=>row.confidence??'legacy'),
  misses:rows.filter(row=>!top(row,3)).map(({route,query,rank,first})=>({route,query,rank,first}))
 };
}
function latency(values){
 const t=[...values].sort((a,b)=>a-b);
 const ms=value=>+value.toFixed(3);
 const at=p=>ms(t[Math.max(0,Math.ceil(t.length*p)-1)]);
 return {samples:t.length,mean_ms:ms(t.reduce((a,b)=>a+b,0)/t.length),p50_ms:at(.5),p95_ms:at(.95),p99_ms:at(.99),max_ms:at(1)};
}

async function run(r){
 // Use the built-in registry, regardless of the invoking terminal's optional extensions.
 delete process.env.GP_EXTENSION_PROJECT;
 const {compact}=await import('../lib/discovery.mjs');
 const {inventory}=await import('../lib/access.mjs');
 const {tools}=await import('../lib/toolbox.mjs');
 const raw=fs.readFileSync(url('./search-corpus.tsv'),'utf8');
 const modules=fs.readdirSync(url('../lib/')).filter(file=>/^discovery-.*\.mjs$/u.test(file)).sort();
 r.hashes={discovery:sha(fs.readFileSync(url('../lib/discovery.mjs'))),corpus:sha(raw),
  discovery_modules:Object.fromEntries(modules.map(file=>[file,sha(fs.readFileSync(url('../lib/'+file)))])),
  supplementary:sha(JSON.stringify({regressions,misspellings,unrelated}))};
 const all=new Set(inventory('full').flatMap(t=>(t.inputSchema.properties.op?.enum??[undefined]).map(op=>tools.get(t.name).route({op}))));
 assert(all.size>=202);
 const corpus=parseCorpus(raw,all);
 assert.equal(unrelated.length,100);
 assert.equal(new Set(unrelated).size,unrelated.length);
 r.checks.push(all.size+' built-in routes, '+corpus.length+' unique non-exact requests');
 const engines={};
 for(const profile of ['full','read','play']){
  const ctx=engines[profile]=engine(profile,compact,inventory,tools,all);
  ctx.verify();
  r.profiles[profile]=ctx.stats;
  r.checks.push(profile+': catalog, scope, stable pagination, exact names, schemas and dispatch resolution');
 }
 const ctx=engines.full;
 const probe=ctx.find({query:'',limit:1});
 assert.equal(probe.search_revision??1,baseline?1:3,'Use --baseline only with the original search implementation');
 r.search_revision=probe.search_revision??1;
 const timings=[];
 const rows=measure(corpus,ctx,timings);
 Object.assign(r,score(rows),{timing:latency(timings)});
 const extra=measure(expand(regressions),ctx);
 const typos=measure(expand(misspellings),ctx);
 const negatives=measure(unrelated.map(query=>({query})),ctx);
 r.regressions=summarize(extra);
 r.misspellings=summarize(typos);
 r.negative={total:negatives.length,empty:negatives.filter(row=>!row.count).length,
  high_confidence:baseline?null:negatives.filter(row=>high(row.confidence)).length};
 r.samples={natural:rows,regressions:extra,misspellings:typos,negative:negatives};
 // Exercise fallback recommendations in restricted profiles under the same
 // wording as full. No authorization is ever granted just because a route ranks.
 for(const profile of ['read','play']){
  const scoped=engines[profile];
  for(const {query} of [...corpus,...extra,...typos,...negatives])scoped.find({query,limit:10});
  r.checks.push(profile+': no forbidden routes in results or search hints');
 }
 // Re-query a known miss (including schema) to verify the full index is visible
 // even when all lexical paths fail. No schema should be needed to recover.
 if(!baseline){
  const miss=ctx.find({query:'qzxvtnpjlqk',schema:true});
  assert.equal(miss.count,0,'Unrelated noise must not produce candidate routes');
  assert.equal(miss.route_index?.length,all.size);
  r.checks.push('No-match route index is a complete independent recovery path');
  const goal=(label,ok)=>(ok?r.checks:r.failures).push(label);
  goal('Natural-language top 3 at least 95%',r.natural.top3*100>=95*r.natural.total);
  goal('Natural-language top 10 at least 99%',r.natural.top10*100>=99*r.natural.total);
  goal('Fewer than 2% out-of-domain high-confidence answers',r.negative.high_confidence*100<2*r.negative.total);
  goal('All user regression cases in top 10',r.regressions.top10===r.regressions.total);
  goal('At least 80% of misspellings in top 10',r.misspellings.top10*100>=80*r.misspellings.total);
 }
 r.ok=r.failures.length===0;
}

const r={ok:false,baseline,started:new Date().toISOString(),node:process.version,checks:[],failures:[],profiles:{}};
try{
 await run(r);
}catch(error){
 r.error=error.stack;
}finally{
 r.finished=new Date().toISOString();
 // A mistaken --baseline on the upgraded engine must not replace the archived original.
 if((!baseline||r.ok)&&(!json||flags.has('--report')))atomic(fileURLToPath(url('./out/'+name+'.json')),JSON.stringify(r,null,2)+'\n');
 if(json)console.log(JSON.stringify(r));
 else {
  console.log(name,JSON.stringify({ok:r.ok,natural:r.natural,confidence_quality:r.confidence_quality,regressions:r.regressions,misspellings:r.misspellings,negative:r.negative,timing:r.timing}));
  if(!r.ok)console.error(r.error??r.failures.join('\n'));
 }
 if(!r.ok)process.exitCode=1;
}
