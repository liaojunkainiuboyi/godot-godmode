// Additional recall only. Never dispatch, synthesize a route, or load a
// different profile. Typed names, class members and symbols stay literal.
import {splitIdentifiers} from './discovery-concepts.mjs';
import {colloquialMatches} from './discovery-phrases.mjs';

// A request to inspect is different from the read-only access profile:
// e.g. syntax checks and call stacks are useful in full mode even when
// the caller says "only check". This filters suggestions, never permissions.
// Mixed read/write operations such as settings remain available for previews.
const mutations=new Set((
 'node.create node.delete node.reparent node.set_prop signal.connect signal.disconnect '+
 'editor.launch editor.play editor.stop editor.quit editor.open_scene editor.save_scene editor.undo editor.redo editor.eval editor.set_auto_tick editor.reload_fs '+
 'runtime.launch runtime.stop runtime.pause runtime.step runtime.step_until runtime.input runtime.ui_click runtime.set_prop runtime.eval runtime.call runtime.reload_script '+
 'runtime.profile_start runtime.profile_mark runtime.profile_stop runtime.record_start runtime.record_stop runtime.replay runtime.watch_signal runtime.unwatch_signal runtime.snapshot runtime.drop_snapshot runtime.restore runtime.seed runtime.timescale '+
 'debug.continue debug.launch debug.attach debug.disconnect debug.pause debug.step debug.eval lsp.shutdown '+
 'workshop.invoke workshop.plugin workshop.instance workshop.paint workshop.respond workshop.install_asset workshop.recipe workshop.select build.deploy build.export blender.send blender.receive'
).split(' '));
const excludedActions=[
 [/^(?:修改|写|调整|设置|设为|更新|更改|变更|编辑(?!器)|回血|赋值|改|edit|modif|writ|chang|set|updat|adjust|heal)/,/\.set_prop$|^workshop\.(?:batch|code)$|^project\.(?:batch|engine_batch)$/],
 [/^(?:删|移除|清除|卸载|丢弃|delet|remov|drop|clear|uninstall)/,/\.delete$|\.drop_snapshot$|^project\.(?:addon|batch|bridge)$/],
 [/^(?:保存|存盘|存档|sav)/,/\.save_scene$|\.snapshot$/],
 [/^(?:恢复|还原|回滚|读档|restore|rollback|revert)/,/\.restore$|\.rollback$|\.recover$|^debug\.continue$/],
 [/^(?:重载|热更|重新加载|加载|刷新|reload|refresh)/,/\.reload_(?:script|fs)$|^workshop\.plugin$/],
 [/^(?:启动|重启|重开|打开|运行|执行|调用|restart|reboot|start|launch|open|run|execut|invok|call)/,/\.launch$|\.play$|\.open_scene$|\.eval$|\.invoke$|\.call$/],
 [/^(?:停止|停掉|退出|关闭|stop|clos|quit|exit)/,/\.stop$|\.quit$|_stop$/],
 [/^(?:暂停|冻住|冻结|定住|pause|paus(?:ing|ed)|freez)/,/\.pause$/],
 [/^(?:点击|按下|戳|敲|click|tap|press)/,/^runtime\.(?:input|ui_click)$/],
 [/^(?:安装|部署|install|deploy)/,/^project\.(?:bridge|addon)$|^build\.deploy$|^workshop\.install_asset$/],
 [/^(?:添加|新增|创建|新建|插入|add|creat|insert)/,/^node\.create$|^workshop\.(?:instance|install_asset)$/]
];
const negative=/(?:不(?:要|用|想|需要|必|许|能)?|禁止|别|勿|无需|无须)(?:再|去|直接|擅自|继续|自动)?|\b(?:not|never|don['’]?t|avoid|without)\s+(?:(?:actually|ever|just|also|automatically)\s+)?/gu;
export function queryGuard(query){
 const text=query.normalize('NFKC').toLowerCase();
 const readOnly=/(?:只|仅)(?:想|需|要)?(?:查看|查|看|读|获取|显示|检查|列出)|\b(?:read[- ]only|only (?:look|read|view|check|show|inspect))\b/.test(text);
 const denied=new Set();
 let positive=text;
 for(const m of text.matchAll(negative)){
  const phrase=text.slice(m.index+m[0].length).trimStart();
  for(const [verb,routes] of excludedActions){
   const action=verb.exec(phrase);
   if(!action)continue;
   denied.add(routes);
   positive=positive.replace(m[0]+action[0],' ');
  }
 }
 if(!denied.size&&!readOnly)return null;
 // Keep an explicitly requested second action in mixed requests such as
 // "restore without saving". Suppress unrelated mutations on mere refusal.
 const otherAction=/写入|设置|修改|删除|添加|创建|打开|开到|开进|开启|调起|拉起|启动|执行|关闭|停止|暂停|冻住|解冻|继续|接着|读档|恢复|还原|保存|重载|热更|刷新|加载|生效|播放|回放|部署|安装|替换|更新|切换|启用|填充|插入|\b(?:write|set|modify|delete|add|create|open|start|launch|run|close|stop|pause|unpause|freeze|unfreeze|resume|restore|save|reload|refresh|load|apply|play|replay|deploy|install|replace|update|switch|enable)\b/.test(positive);
 // A read-only editor can also be the subject of a question about logs
 // or selection. Keep launch only for a launch request or the mode name.
 const readOnlyLaunch=/(?:只读|只看不改|\bread[- ]only\b)/.test(text)&&
  /(?:工程|项目|编辑器|godot|\b(?:editor|project)\b)/.test(text)&&
  /(?:打开|开到|开进|开启|开个|开一下|开编辑器|开工程|开项目|启动|调起|拉起|\b(?:open|load|launch|start|bring up|boot|fire up)\b|^(?:只读(?:模式)?编辑器|编辑器只读(?:模式)?|read[- ]only editor)$)/.test(positive.trim());
 return route=>{
  for(const routes of denied)if(routes.test(route))return false;
  if(readOnlyLaunch&&route==='editor.launch')return true;
  if((readOnly||!otherAction)&&mutations.has(route))return false;
  return true;
 };
}

export function canRetry(query,primary){
 if(primary.length&&primary[0].confidence!=='low')return false;
 const q=query.normalize('NFKC').trim().toLowerCase();
 if(!q||q==='godot'||!/[a-z\p{Script=Han}]/u.test(q))return false;
 if(/^(?:godot_[a-z0-9_]+|(?:tool|command|route|operation)\s*[: ]\s*[\w.]+|(?:操作名?|工具名?|命令|路由)\s*[: ]?\s*[a-z][\w.]+)$/u.test(q))return false;
 if(/^[a-z_]\w*(?:\s*(?:[.:/]|::)\s*|\s+op\s*=\s*)[a-z_][\w.]*$/u.test(q))return false;
 return true;
}

// Join constituents after conversational insertions or code-style spelling.
// Require a curated whole phrase, never score accidental character bigrams.
const omit=/请帮(?:我|忙)|帮(?:我|忙)|能(?:不能|否)|有没有|看一?下|查一?下|一下子?|一个|这个|这些|那个|那些|对应|目前|正在|当前|某个|所有|最近的|具体|到底|刚才|什么|哪个|是否|请|试试|一份|的|了|在|给|把|里/gu;
const glue=new Set('already now just right currently actually selected current chosen given specified loaded active new existing particular specific please exactly still really latest open named called also own'.split(' '));
const acronyms=new Set('fps gpu cpu lsp dap ide adb apk pck wav glb uid mcp png sfx'.split(' '));
function phraseLookup(text,{postings,compounds},words,offer){
 const tokens=words(text);
 const seen=new Set();
 function lookup(key,weight){
  if(seen.has(key))return;
  seen.add(key);
  const entries=postings.get(key);
  if(!entries||entries.length>4)return;
  for(const entry of entries){
   if(entry.weight>=2)offer(entry.id,key,weight/(1+.25*(entries.length-1)));
  }
 }
 function examine(parts){
  for(let i=0;i<parts.length;i++){
   let key='';
   for(let j=i;j<parts.length&&j<i+5;j++){
    const word=parts[j];
    if(!/^[a-z0-9]+$/.test(word))break;
    key+=word;
    if(key.length>48)break;
    if(j>i&&acronyms.has(key))lookup(key,.97);
    if(key.length<6)continue;
    const variants=compounds.get(key)??compounds.get(key.replace(/^(save|read|inspect|get)(?:open|current|active|selected|live)/,'$1'));
    if(variants)for(const phrase of variants)lookup(phrase,key.length>=10?.91:.74);
    if(j>i&&key.length>=8)lookup(key,.74);
   }
  }
 }
 examine(tokens);
 if(tokens.some(t=>glue.has(t)))examine(tokens.filter(t=>!glue.has(t)));
 // CJK spacers and modifiers can separate the noun and the action.
 for(const block of text.match(/\p{Script=Han}+/gu)??[]){
  const cleaned=block.replace(omit,'');
  if(cleaned===block)continue;
  const points=[...cleaned];
  for(let i=0;i<points.length;i++){
   let key='';
   for(let j=i;j<points.length&&j<i+10;j++){
    key+=points[j];
    if(j-i>=3&&!block.includes(key)&&postings.has(key))lookup(key,.85);
   }
  }
 }
}

// Expand symptoms into subject + action only when the context supports it.
// These are private semantic cues. Only a matching, visible row can be added.
function expand(text,add){
 const has=re=>re.test(text);
 const plane=has(/二维|俯视|平面|\b(?:2\s*d|top down|side scroller)\b/);
 const actor=has(/玩家|敌人|怪物|角色|主角|人物|守卫|小怪|僵尸|小人|追兵|\b(?:npcs?|players?|characters?|enemies|enemy|guards?|avatars?|monsters?|hero|agents?)\b/);
 // Weak queries often describe the desired observation rather than an API.
 // Require an object and a contextual cue before proposing a route.
 if(has(/光标|调用点|函数|方法|\b(?:cursor|function|method|call site)\b/)&&
    has(/传(?:入|哪些|什么|几个)|形参|参数.*(?:提示|要求|类型)|\b(?:args?|arguments?|parameters?|signature)\b/)&&
    !has(/运行时|执行|调用方法|\b(?:invoke|execute|runtime)\b/))add('lsp.signature','参数提示 / signature help');
 if(has(/调试|中断处|断点|\b(?:debugger|breakpoints?|debugging)\b/)&&
    has(/继续|恢复|接着跑|放行|\b(?:resume|keep running|continue)\b/))add('debug.continue','继续调试 / resume');
 if(has(/项目|工程|事务|\b(?:project|transactions?)\b/)){
  if(has(/历史|之前|上次|做过|最近|\b(?:past|previous|recent|history)\b/)&&
     has(/修改|编辑|操作|事务|改过|\b(?:edits?|changes?|transactions?)\b/))add('project.history','修改记录 / transaction history');
  if(has(/旧|老|版本|引擎|\b(?:old|legacy|versions?|engine)\b/)&&
     has(/迁移|升级|转换|\b(?:migrat\w*|upgrad\w*|convert\w*)\b/)&&
     !has(/脚本|接口|资源|标识|\b(?:api|uid|resources?|assets?)\b/))add('project.migrate','工程迁移 / migration');
 }
 if(has(/导出|构建|打包|\b(?:export|build|packaging)\b/)&&
    has(/环境|诊断|工具链|配置检查|\b(?:environment|toolchain|diagnos\w*|dependencies|prerequisites)\b/))add('build.doctor','构建环境 / build tools');
 if(has(/连上|连接|网络|联机|多人|\b(?:connected|network|multiplayer|peers?)\b/)&&
    has(/所有权|控制权|哪些玩家|玩家列表|对等端|\b(?:ownership|authority|player list|who is connected)\b/))add('world.peers','联机控制权 / peer authority');
 if(has(/主机|服务端|服务器|\b(?:host|server)\b/)&&has(/客户端|客户机|\bclients?\b/)&&
    has(/复制|同步|一致|\b(?:synchron\w*|replication|sync)\b/))add('qa.multiplayer','多人同步 / multiplayer replication');
 if(has(/模型|网格|\b(?:models?|meshes|mesh|glb)\b/)&&
    has(/比对|对比|比较|新旧|前后|\b(?:compare|diff|before and after)\b/)&&
    has(/层级|贴图|材质|动画|骨骼|\b(?:materials?|textures?|animations?|hierarchy|bones?)\b/))add('blender.compare','模型结构对比 / GLB comparison');
 if(has(/碰撞|物理形状|\b(?:collision|physics shapes?)\b/)&&
    has(/环境|周边|场景概览|导航物体|\b(?:surroundings|environment|survey|overview)\b/))add('world.survey','物理环境 / survey');
 const ground=has(/地板|脚下|地面|地砖|地毯|地上|着地|落地|脚底|靠地|挨地|贴地|\b(?:ground|floor|terrain|surface)\b/);
 const object=actor||has(/家具|道具|模型|场景|椅|桌|床|柜|箱|沙发|物件|物体|摆件|资产|东西|机器|\b(?:furniture|meshes|mesh|assets?|sofas?|chairs?|beds?|tables?|props?|items?|objects?|models?|bodies|body)\b/);
 const penetration=has(/(?:嵌|陷|埋|钻|穿|挤|插|卡|陷落|扎)(?:到|进|入|在|向|过|透|到了|着)?.{0,6}(?:墙|地板|地砖|地面|地里|门板|柜子|柱子|身体|身体里)|\b(?:sink(?:ing)?|sunk|buried|embedded|clip(?:s|ped|ping)?|poke(?:s|d)?|penetrat(?:e|ed|ing)|stuck)\b.{0,16}\b(?:into|through|inside|within|under|in|below)\b/);
 if((penetration&&(ground||object||has(/墙|门板|\b(?:wall|door)\b/)))||
    object&&has(/互相.{0,5}(?:挤|插|叠|穿)|(?:挤|叠|插|陷|粘|卡).{0,4}(?:一起|彼此|对方)|\b(?:intersect(?:s|ed|ing)?|penetrate|overlap(?:s|ping)?|interpenetrate|clip through)\b/)){
  add('world.overlap','穿模 / overlap');
 }else if(has(/(?:漂|飘|浮|悬|吊)(?:了|着)?(?:在|于|到|离)?(?:半空|空中|空里|天上)|浮着|飘着|不着地|没着地|不贴地|没贴地|悬在地|空中漂|半空中|\b(?:levitat(?:e|es|ing)|mid ?air|floating|hovering|ungrounded)\b/)||
    ground&&has(/空隙|缝|间隔|空的|支承|挨|贴|接触|接地|触地|没碰|着地|离开|隔|落在|靠在|空了|腾空|紧靠|不稳|稳稳|高出|撑住|悬|飘|浮|漂|\b(?:gap|sit|sitting|rests?|flush|touch(?:es|ing)?|unsupported|suspended|off|above|contact|distance)\b/)||
    object&&has(/底下.{0,5}空|下方.{0,5}空|脚下没|腾空|不落地|浮起|没撑住|\b(?:air|gap)\b.{0,10}\b(?:under|beneath|underneath)\b/)){
  add('world.support','悬空 / floor gap');
 }
 if(has(/磕到|碰见啥|撞了什么|刚[刚才].{0,6}(?:碰|撞)|撞的是谁|碰的是谁|\b(?:bump(?:ed)? into|collid(?:e|ed) with|ran into|contact normals?|slide contacts?)\b/)){
  add('runtime.contacts','接触物体 / collision contacts');
 }
 const doorway=has(/走廊|门洞|通道|过道|宽度|胶囊|净高|通行|门框|\b(?:doorway|corridor|passage|capsule|clearance|hallway)\b/);
 if(doorway&&has(/多宽|够不够|够宽|挤过|钻过|过去吗|能过|过得去|走得过|宽不宽|容纳|可走|\b(?:fit|wide|tight|narrow|large|room|squeeze|passable|traversable)\b/)){
  add('world.scan','通行净空 / clearance');
 }else if(has(/追不上|追不到|追不着|过不来|进不去|出不来|走不动|走不过|绕不过|绕远|绕圈|堵在|走得过去|能走到|能否到达|如何到达|无法靠近|到不达|寻不到路|找不到路|找条路|从.{1,8}(?:去|到|走向).{0,8}(?:点|出口|终点|门口)|\b(?:reach(?:es|ing)?|chase|chasing|walk through|navigate to|navigate around|stuck at|move past|get past|get into|go around|blocked by|way around|route to)\b/)&&
           (actor||plane||doorway||has(/迷宫|障碍|房间|终点|出口|门口|起点|走路|路口|\b(?:door|room|maze|exit|destination|target|barrier|path|obstacles?)\b/))){
  add(plane?'world.route2d':'world.route',plane?'二维寻路 / 2D path':'路径可达 / pathfinding');
 }
 if(has(/按钮|开始键|控件|菜单|界面|点击|鼠标|按键|\b(?:buttons?|menus?|ui|controls?|click|tap)\b/)&&
    has(/没动静|没(?:有)?反应|没响应|没用|没效果|无效|没法按|点不|遮住|挡着|按不到|失灵|被盖|戳不|\b(?:unresponsive|not responding|unreachable|hidden behind|obscured|unclickable|blocked|nothing happens|no response|won['’]?t work|(?:not|n['’]?t) (?:respond|click|tap|work))\b/)){
  add('world.ui_audit','按钮遮挡 / UI audit');
 }
 if(has(/(?:一秒|每秒).{0,12}(?:张|帧|刷新)|每秒钟多少|帧数到底|帧速率|\b(?:f p s|frame ?rate|frames? .{0,16}(?:per second|a second))\b/))add('runtime.perf','帧率 / fps');
 if(has(/一顿一顿|不流畅|不顺滑|卡成|卡一卡|卡一下|一跳一跳|忽快忽慢|时不时卡|卡得厉害|卡成狗|很卡|掉桢|爆卡|\b(?:choppy|stutter(?:s|ing)?|hitching|laggy|frame spikes?|framedrops?|microstutters?)\b/)){
  add('runtime.profile','卡顿 / frame time');
 }
 if(has(/脚本|函数|方法|代码|\b(?:routines?|functions?|scripts?|methods?|code)\b/)){
  if(has(/耗时|拖[慢累]|费时|耗费|最花|最卡|最吃|占用|吃掉|瓶颈|慢在哪|\b(?:bottleneck|costly|expensive|hog(?:s|ging)?|time consuming|slowest|slow down)\b/))add('review.functions','脚本耗时 / function timings');
  if(has(/边跑边|本局|不停机|无需重开|不重进|马上生效|热替换|立即更新|游戏中生效|边玩边|\b(?:while (?:playing|running)|without (?:restarting|stopping)|on the fly|mid game|live update)\b/)&&
     has(/改|换|刷新|生效|更新|加载|同步|\b(?:refresh|reload|change|swap|apply|replace|update)\b/))add('runtime.reload_script','热重载 / hot reload');
 }
 if(has(/内存|占用|\b(?:ram|heap|memory)\b/)&&has(/涨|升高|增长|爆|积累|不降|不放|越[来跑]|泄[露漏]|\b(?:grows?|climb(?:s|ing)?|ris(?:ing|es)|increas(?:e|es|ing)|leak(?:s|ing)?)\b/))add('review.memory','内存增长 / memory growth');
 if(has(/听不(?:见|到)|不出声|没(?:有)?声响|静悄悄|不响了|\b(?:cannot|can['’]?t|unable to) (?:i |we )?hear\b|\b(?:silent|muted|inaudible)\b/)&&!has(/视频|片段|录像|\b(?:video|movie|clip|footage|screencast)\b/))add('review.audio','声音 / audio bus');
 if(has(/连累|牵连|影响到|会坏|谁会[坏受]|波及|哪些.{0,6}会报错|\b(?:affected|break(?:s)? if|depend(?:s)? (?:upon|on)|impacted)\b/)&&
    has(/资源|贴图|脚本|文件|场景|删除|移除|挪走|丢掉|\b(?:scenes?|assets?|files?|sprite|resources?|delete|remove|rename)\b/))add('project.impact','影响范围 / dependencies');
 if(has(/资源|依赖|文件|链接|\b(?:references?|assets?|links?|dependencies|paths?)\b/)&&
    has(/损坏|缺了|坏掉|找不到|丢了|断了|失联|\b(?:unresolved|dead|dangling|broken|invalid|missing)\b/))add('project.audit','失效引用 / broken references');
 if(has(/能(?:做|干|用|调用|执行).{0,6}(?:哪些|什么|啥)|支持.{0,5}(?:哪些|什么|啥).{0,4}(?:功能|命令|接口|操作)|\b(?:available (?:features|tools)|what can .{0,15}(?:mcp|tool|plugin|you) do)\b/))add('project.catalog','可用功能 / capabilities');
 if(has(/截图|截个|截下|拍一张|照一张|留张图|\b(?:take a pic|grab a (?:shot|pic)|screen ?grab)\b/)&&!has(/多张|多机位|对比|比较|录制|\b(?:compare|diff|record)\b/)){
  add(has(/编辑器|视口|\b(?:editor|viewport)\b/)?'editor.capture':'runtime.capture','截屏 / screenshot');
 }
 if((actor||has(/血条|血量|回血|\bhp\b/))&&has(/血条|血量|回血|生命点|\b(?:hp|hit points?|health)\b/)){
  if(has(/设置|设为|设成|改为|改到|改成|回血|加满|调到|调低|调高|增减|扣掉|赋值|\b(?:set|change|modify|adjust|restore|increase|decrease)\b/))add('runtime.set_prop','属性赋值 / set property');
  if(has(/还剩|多少|还[有能]|查|显示|读|只看|\b(?:read|get|show|check|remaining|left)\b/))add('runtime.get_prop','读取属性 / get property');
 }
 if(has(/场景|关卡|地图|\b(?:scene|level)\b/)&&
    has(/保存|存一下|存起来|留存|保留下来|存盘|\b(?:save|write to disk)\b/)&&!has(/存档|快照|图片|截|未保存|没保存|上次|存过|\b(?:unsaved|snapshot|image|screenshot)\b/))add('editor.save_scene','保存场景 / save scene');
}

// Elliptical requests can omit the subject, or insert a classifier
// between the two halves of a verb. Use only constrained substitutions
// and never feed rewritten input back into the exact-name resolver.
function shorthand(text,add){
 const has=re=>re.test(text);
 if(has(/(?:开|启动|调起|拉起|运行)(?:起来|一下|下|个|一个)?\s*godot\b|\b(?:start|launch|open|boot)\s+godot\b/)&&!has(/游戏|运行时|场景|文件|项目设置|\b(?:game|scene|file|runtime)\b/))add('editor.launch','启动编辑器');
 if(has(/子节点|下边|下面|底下|子级|树下/)&&has(/挂|建|放|加|插入/)&&has(/\b(?:sprite|node|label|button|control|camera|mesh instance|area|timer|collision shape|audio stream player|light|color rect)\s*(?:2d|3d)?\b/)&&!has(/移动|挪|改挂|换到/))add('node.create','添加子节点');
 if(has(/信号|事件|\b(?:pressed|released|timeout|toggled|input event|value changed|body entered|area entered)\b/)&&has(/接给|接到哪|连给|谁在听|谁接收|谁处理|谁响应|回调是|绑了谁/))add('signal.list','信号连接');
 if(has(/开了?几[局份个]|几[局份个]在跑|同时跑几/)&&has(/局|实例|客户端|窗口|游戏|进程/))add('runtime.instances','游戏实例');
 if(has(/(?:抓|截|拍|留|存)(?:下|一?张|个|一?幅|一下|一?份)?(?:图|屏|画面|照片|快照图)/)&&!has(/对比|前后|多角度|多张|序列|导出|多个|裁剪|贴图|比较/))add(has(/编辑器|视口/)?'editor.capture':'runtime.capture','截取画面');
 if(has(/(?:开|新|上|此|本|这|那|当前)(?:一)?局|游戏|运行时|实机/)&&has(/报.{0,3}错|报.{0,3}警告|红字|报了啥|输出了啥|打了啥|日志/)&&!has(/编辑器|构建|导出/))add('runtime.logs','游戏日志');
 if(has(/(?:删|扔|丢|清掉|去掉|清除|移除|不要了)/)&&has(/存档|[老旧]档|游戏快照|状态快照/))add('runtime.drop_snapshot','移除快照');
 if(has(/(?:点|戳|按)(?:下|一下|击|那个|这个|一?次)?(?:开始游戏|新游戏|继续游戏|重新开始|设置按钮|退出按钮)/)&&!has(/无效|失灵|没[有反]|不动|不[了到]|遮挡|没用|不起/))add('runtime.ui_click','点击界面');
 if(has(/冻(?:结|在|住)|定格|停在这|先别动/)&&!has(/动画|视频|帧率|线程|账号|内存|崩溃|卡死|断点/))add('runtime.pause','暂停游戏');
 if(has(/(?:[一二三四五六七八九十百]分之[一二三四五六七八九]|\d+\s*\/\s*\d+|\d+(?:\.\d+)?\s*[x倍])\s*(?:速|时间)|时间.{0,5}(?:减半|变慢|翻倍)/)&&!has(/动画|录像|视频|录音|音频|播放/))add('runtime.timescale','时间倍率');
 if(has(/入参|实参|形参/)&&has(/填|传|几个|什么|啥|类型|顺序|提示/))add('lsp.signature','参数提示');
 if(has(/线程|\bthreads?\b/)&&has(/多少|几[个条]|都有|列|哪些|看|调试|\b(?:list|count|show|how many|debug)\b/)&&!has(/渲染|物理|工作池|资源加载/))add('debug.threads','调试线程');
 if(has(/断点|这行|当前行|停住的地方|断住/)&&has(/接着跑|继续执行|继续跑|放行/))add('debug.continue','继续执行');
 if(has(/改动|更名|删掉|改名|移走|重命名/)&&has(/波及|影响到谁|连累|受牵连|导致.{0,5}报错/))add('project.impact','影响范围');
 if(has(/这条路|路线|路径|路口|岔路|小路/)&&has(/能通|走得通|走不通|能不能走|堵了|通不通|通得过/))add(has(/二维|2d/)?'world.route2d':'world.route','路径可达性');
 if(has(/逻辑|方法|代码|脚本|函数/)&&has(/哪.{0,8}(?:最久|最耗时|最慢|最吃性能|跑得慢)/))add('review.functions','函数耗时');
 if(has(/铺|涂|摆|刷|画/)&&has(/(?:几|[一二三四五六七八九十]|[0-9]+)?格(?:砖|地板|地形|草地)|瓷砖|地砖|瓦片/))add('workshop.paint','绘制瓦片');
 if(has(/模态框|模态窗口|模态对话框|\bmodal dialogs?\b/)&&!has(/确认|取消|关掉|关闭|点击|\b(?:dismiss|close|accept)\b/))add('workshop.dialogs','检查弹窗');
 if(has(/(?:打|出|构建|生成|导出)(?:个|一个|一份|一下|一套|一个新|一版)(?:安装|发布|游戏|程序)?包/)&&!has(/补丁|签名|增量|校验|失败|校对|预设/))add('build.export','打包');
}

function paraphrases(text,add){
 const has=re=>re.test(text);
 if(has(/\b(?:reapply|reinstate|redo|repeat)\b/)&&has(/\b(?:undid|undone|reversed|undo|change|edit)\b/))add('editor.redo','redo');
 if(has(/\b(?:commands|tools|operations|features|capabilities)\b/)&&has(/\b(?:available|choose|supported|options|do you have|can (?:we|i|you) use)\b/))add('project.catalog','available operations');
 if(has(/\b(?:preview|playtest|game|scene)\b/)&&has(/\b(?:editor|ide)\b/)&&has(/\b(?:end|halt|stop|terminate)\b/)&&!has(/\b(?:debug|build|web|export)\b/))add('editor.stop','stop editor playtest');
 if(has(/\b(?:unhook|unlink|detach|disconnect|unbind)\b/)&&has(/\b(?:handler|signal|callback|listener)\b/))add('signal.disconnect','disconnect signal');
 if(has(/\b(?:launch|spin up|boot|start|run)\b/)&&has(/\b(?:copy|instance|client)\b/)&&has(/\b(?:game|runtime|gameplay)\b/)&&!has(/\b(?:multiplayer|synchroni[sz]e|host|server|editor)\b/))add('runtime.launch','launch instance');
 if(has(/\b(?:unsubscribe|stop (?:watching|subscribing|monitoring|listening)|remove (?:a |the )?watch)\b/)&&!has(/\b(?:newsletter|mail|channel|youtube|podcast)\b/))add('runtime.unwatch_signal','unwatch signal');
 if(has(/\b(?:signals?|events?)\b/)&&has(/\b(?:fired|emitted|received|firing|triggered|history)\b/))add('runtime.events','signal history');
 if(has(/\b(?:begin|start|keep|record|collect)\b/)&&has(/\b(?:frame times?|frame timings?|performance data|frametimes?)\b/)&&!has(/\b(?:stop|finish|end|status|single)\b/))add('runtime.profile_start','start profiling');
 if(has(/\b(?:restore|reinstate|recover|revert|load)\b/)&&has(/\b(?:captured|snapshot|saved state|checkpoint|previous state)\b/)&&!has(/\b(?:files?|project|transaction|editor|scene)\b/))add('runtime.restore','restore snapshot');
 if(has(/\b(?:remember|start recording|capture|record|save)\b/)&&has(/\b(?:inputs?|keystrokes|keypresses|button presses|key presses|controls)\b/)&&!has(/\b(?:stop|finish|replay|binding|shortcut|settings?)\b/))add('runtime.record_start','record inputs');
 if(has(/\b(?:keystroke|hotkey|key combination|shortcut|key binding)\b/)&&has(/\b(?:assigned|bound|binding|editor|mapped)\b/))add('workshop.shortcuts','editor shortcuts');
 if(has(/\b(?:export|build|apk|packaging)\b/)&&has(/\b(?:required|prerequisites|setup|dependencies|toolchain|installed|missing tools)\b/))add('build.doctor','build prerequisites');
}

export function retrySearch(query,primary,rows,index,words){
 const text=splitIdentifiers(query).replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim();
 const allowed=queryGuard(query);
 if(allowed)primary=primary.filter(x=>allowed(x.r.route));
 const extra=new Map();
 function offer(id,key,weight){
  if(id<0||allowed&&!allowed(rows[id].route)||weight<=(extra.get(id)?.weight??0))return;
  extra.set(id,{key,weight});
 }
 colloquialMatches(text,(route,key)=>offer(rows.findIndex(r=>r.route===route),key,1.14));
 expand(text,(route,key)=>offer(rows.findIndex(r=>r.route===route),key,1.2));
 if(/\p{Script=Han}/u.test(text))shorthand(text,(route,key)=>offer(rows.findIndex(r=>r.route===route),key,1.08));
 if(/[a-z]/.test(text))paraphrases(text,(route,key)=>offer(rows.findIndex(r=>r.route===route),key,1.08));
 phraseLookup(text,index,words,offer);
 if(!extra.size)return primary;
 const current=new Map(primary.map(x=>[x.id,x]));
 const peak=primary[0]?.score||1;
 const added=[];
 for(const [id,{key,weight}] of extra){
  const r=rows[id],old=current.get(id);
  if(old&&weight<1)continue;
  const matched_terms=[...new Set([key,...(old?.matched_terms??[])])].slice(0,7);
  const item={...old,r,id,confidence:'low',score:Math.max(old?.score??0,peak*weight),matched_terms};
  added.push(item);
 }
 if(!added.length)return primary;
 const replaced=new Set(added.map(x=>x.id));
 return [...primary.filter(x=>!replaced.has(x.id)),...added].sort((a,b)=>b.score-a.score||a.id-b.id);
}
