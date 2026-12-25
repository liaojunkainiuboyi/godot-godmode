// Supplement lexical matches with combinations of scope, subject and action.
// These cues are deliberately independent of word order (except for transfer
// direction). They can promote a candidate, never grant it or dispatch it.
const vocabulary={
 editor:/编辑器|编辑模式|编辑时|工作区|编辑窗口|编辑中?的?场景|\b(?:editor|workspace)\b/,
 game:/游戏|运行(?:中|时|期|实例)|实例进程|试玩|开服|\b(?:runtime|game|gameplay|live)\b/,
 project:/项目|工程|离线|静态|\b(?:project|offline)\b/,
 scene:/场景|关卡|地图文件|\b(?:scene|level|tscn)\b/,
 node:/节点|结点|子物体|子对象|\b(?:nodes?|child|node[23]d)\b/,
 parent:/父(?:级|节点|对象|物体|层)|上级节点|另一个父|\b(?:parent|reparent)\b/,
 signal:/信号|回调|\b(?:signals?|callbacks?)\b/,
 event:/事件|\bevents?\b/,
 listen:/监听|订阅|收集|监控|观察|\b(?:watch(?:ing)?|unwatch|subscribe|unsubscribe|subscriptions?|monitor|listeners?|listen)\b/,
 binding:/绑定|连接|连上|连到|接到|连给|接入|\b(?:connect|link|bind|binding|connection)\b/,
 disconnect:/断开|断掉|解绑|解除|取消|移除|去掉|取消订阅|\b(?:cancel|disconnect|unwatch|unsubscribe|unlink|unbind|remove|detach)\b/,
 history:/历史|记录|收到|收到了|触发过|收到过|之前|已监听|\b(?:past|history|captured|recorded|received)\b/,
 property:/属性|参数|变量|数值|坐标|位置|血量|速度|生命值|(?:节点|物体|对象)(?:现在|原来|当前)?的?值|\b(?:property|properties|value|variable|velocity|position|health|prop)\b/,
 data:/属性|变量|数值|血量|生命值|坐标|速度|\b(?:velocity|position|health|property|properties|variable|prop|value)\b/,
 script:/脚本|代码|\b(?:gdscript|source|code|scripts?)\b/,
 plugin:/插件|\b(?:addons?|plugins?)\b/,
 bridge:/桥接|桥插件|\b(?:pipeline|bridge)\b/,
 docs:/文档|参考手册|帮助文档|\b(?:docs|documentation)\b/,
 debug:/调试|断点|断住|堆栈|调用栈|\b(?:debug|debugger|debugging|dap|breakpoints?|netcoredbg)\b/,
 language:/语义服务|语言服务|代码提示|代码符号|\b(?:lsp|omnisharp|language (?:service|server))\b/,
 thread:/线程|\bthreads?\b/,
 stack:/调用栈|堆栈|栈帧|调用链|调用方|调用者|谁调用|从哪.{0,5}(?:方法|函数|调用)|\b(?:stack|backtrace|caller|call chain)\b/,
 variable:/变量|局部值|作用域|\b(?:locals?|variables?|scope)\b/,
 evaluation:/表达式|求值|计算式|\b(?:evaluate|expression|eval)\b/,
 breakpoint:/断点|\bbreakpoints?\b/,
 stepping:/单步|逐行|跳入|步入|跳过|步过|跳出|步出|下一行|下一句|下一(?:条|个)语句|\bstep(?:ping)?\b/,
 sourceLine:/行号|指定行|某一?行|第\s*[\d一二三四五六七八九十百]+\s*行|\bline\s+(?:number|\d+)\b/,
 attach:/附加|挂接|挂到|接入|附着|接管|\battach\b/,
 logs:/日志|报错|错误|红字|控制台|输出|\b(?:logs?|errors?|output|console)\b/,
 reference:/引用位置|什么地方被使用|用到.*变量|调用.{0,8}的地方|使用位置|被(?:哪些|谁|哪里)(?:使用|调用|引用)|哪里(?:调用|用到|引用)|谁调用|哪些地方(?:引用|调用|用)|查找引用|所有引用|查找用法|谁用|引用点|查(?:一下)?调用|出现位置|哪(?:里|些地方)(?:被|有)?用|\b(?:references|usages|call sites)\b/,
 role:/玩家|角色|人物|游戏内|运行时|\b(?:npcs?|characters?|players?)\b/,
 spatial:/附近|最近|周围|周边|半径|远近|由近到远|距离|为中心|[一二三四五六七八九十百两几\d]+(?:米|公尺|像素)(?:[以之]?内|范围)|\b(?:nearby|closest|nearest|within|radius|proximity)\b/,
 screen:/屏幕|视口|像素|鼠标位置|光标位置|\b(?:screen|viewport|pixels?|cursor)\b/,
 pick:/点选|拾取|命中|指向|指着|选中|映射|投影|坐标转换|点到|\b(?:pick|picking|hit|projected|unproject|under cursor)\b/,
 instances:/实例|进程|多开|开了几|同时运行|\b(?:instances?|process(?:es)?|clients?)\b/,
 inventory:/有多少|哪些|多少个|几个|数量|数目|清单|列表|列出|列举|罗列|所有|全部|枚举|分别(?:叫|是|有)|各自(?:叫|是)|名称列表|\b(?:count|list|how many|enumerate|all)\b/,
 pid:/进程号|进程编号|\bpids?\b/,
 ready:/状态|准备好|就绪|在线|情况|可用吗|在跑吗|好了没|开了没|开着没|是否(?:已|已经)?(?:打开|开启|启动|运行)|(?:启动|打开|运行)了?吗|开着吗|还在(?:运行|跑|录)|进行到|进行中|有没有在|还在|进度|到哪了|是否进行|启动好了|是否在|(?:录|采集|记录|收集)了多少|\b(?:status|ready|readiness|running now|still running|online|progress|available)\b/,
 view:/查看|查询|读取|检查|获取|看看|看一下|看下|显示|查一下|查找|读一下|查所有|已有|列出|查当前|\b(?:read|get|inspect|show|view|find|check|query|list|existing)\b/,
 write:/设置|调整|修改|改变|更改|更新|写入|写成|改成|改为|赋值|设为|设成|\b(?:set|edit|modify|update|change|write|assign)\b/,
 create:/新建|创建|新增|生成|添加|插入|建一?个|加一?个|增加|加(?:物体|子|节点|对象)|放个|\b(?:new|create|add|insert|generate|make)\b/,
 save:/保存|存盘|存起来|存储|储存|存一下|存个|存一份|存到|写入文件|写到磁盘|落盘|备份|存下|\b(?:save|backup|persist)\b/,
 drop:/删(?:除|掉|了|去|一下|(?=一[份个条组]|这|该|那|某|指定|旧|当前|游戏|快照|存档|节点|所有|全部))|丢弃|丢掉|去掉|移除|清理|清空|清除|卸载|卸掉|抛弃|\b(?:drop|delete|remove|clear|discard|erase|uninstall)\b/,
 start:/启动|开启|开始|启用|打开|激活|调起|开一?个|开游戏|开服|拉起|开起来|\b(?:start|launch|begin|open|enable|activate|boot)\b/,
 stop:/关(?:掉|闭|停|一下|了(?!没|吗))|停止|停用|禁用|停掉|离开|结束|退出|终止|停下|不再|不要再|停一?下|\b(?:stop|end|close|exit|quit|finish|terminate|kill|disable|shut down|shutdown)\b/,
 play:/运行|试玩|播放|跑一遍|试跑|\b(?:play|run|playtest)\b/,
 pause:/暂停|停住|定格|冻结|冻住|停止在|停在|暂停住|\b(?:pause|freeze|suspend)\b/,
 resume:/继续|恢复运行|恢复播放|恢复游戏|解除暂停|取消暂停|\b(?:resume|unpause|continue)\b/,
 open:/打开|切到|切换|载入|加载|进入|\b(?:open|switch|load)\b/,
 restore:/还原|恢复|回到|回滚|读档|读取存档|加载|重置到|载入|\b(?:restore|reload|load|revert|recover)\b/,
 snapshot:/快照|存档|读档|保存的?状态|保存好[的了]?状态|备份状态|\b(?:snapshots?|checkpoint|saved state|save state)\b/,
 performance:/性能|采样|帧(?:时间|耗时|延迟)|采集|帧分析|剖析|\b(?:perf|performance|profil(?:e|er|ing)|sampling|samples|frame time|frametime)\b/,
 marker:/标记|标注|打点|打标|标签|\b(?:mark|markers?|bookmark|tag)\b/,
 timing:/录制|记录|收集|采集|采样|监控|追踪|跟踪|分析|剖析|\b(?:record|collect|recording|profile|profiling|sampling|track)\b/,
 input:/输入|按键|操作|键盘|鼠标|键鼠|\b(?:actions?|input|tape|keys?|keyboard|mouse|keystrokes?)\b/,
 record:/录制|录一下|开始录|记录|录入|录下|录好|录过|录的|\b(?:record|recorded|recording|recorder|tape)\b/,
 replay:/重放|复现|回放|重播|重演|再演|再放|再现|再跑|重新播放|\b(?:replay|play ?back|again|rerun)\b/,
 movie:/视频|电影|录屏|录像|无声|音频|\b(?:video|movie|webm|mp4|clip|audio)\b/,
 button:/按钮|控件|界面|菜单|\b(?:ui|controls?|buttons?|widget)\b/,
 click:/点击|单击|点一下|按下|点选|点开|按一下|\b(?:click|press|tap)\b/,
 capture:/截(?:屏|图|张图|个图|一张图|下|取)|抓图|拍(?:照|张照|个照)|画面保存|屏幕快照|\b(?:screenshots?|screen shot|capture|screencap|pngs?)\b/,
 compare:/对比|比较|核对|差异|差分|比对|不一样|对照|基准图|\b(?:diff|compare|comparison|difference)\b/,
 screenshot:/图集|图片|画面|图像|视口|\b(?:images?|viewport)\b/,
 frame:/帧|步进|物理步|推进|\b(?:ticks?|frames?|physics step)\b/,
 until:/直到|直至|条件|满足|为止|\b(?:until|condition)\b/,
 route:/寻路|找路|可达|路径规划|绕路|绕行|绕过|绕开|绕障|避障|躲开|走不|到不了|导航路线|\b(?:pathfinding|path finding|find a path|find path|path planning|pathfinder|path around|[23]d path|route|detour|reachability)\b/,
 two:/二维|平面|俯视|鸟瞰|\b(?:2\s*d|top down)\b/,
 three:/三维|立体|\b3\s*d\b/,
 method:/方法|函数|调用点|\b(?:functions?|methods?|routine|symbol)\b/,
 rename:/重命名|改(?:个|一下)?名|改(?:变|动)?(?:函数|变量|方法|符号|类)名|(?:符号|函数|变量|方法|类)(?:的)?(?:名称|名字)改|\brename\b/,
 declaration:/声明|定义|\b(?:definition|declaration)\b/,
 signature:/形参|签名|参数|\b(?:signature|arguments?|parameters?)\b/,
 symbols:/符号|大纲|\b(?:symbols?|outline)\b/,
 expression:/表达式|(?:脚本|代码)片段|一(?:小)?段(?:脚本|代码)|代码段|执行代码|执行脚本|运行代码|运行脚本|\b(?:snippet|execute code|eval|evaluate)\b/,
 wait:/等待|等到|等候|等(?:它|一个|某)|一直等|等(?=.{1,16}(?:到达|完成|消失|出现|触发|结束|再继续))|\b(?:wait|await|poll)\b/,
 assertion:/断言|是否正确|是否等于|期望值|预期值|符合预期|大于|小于|等于|\b(?:assert|expect|assertion|expected value)\b/,
 steps:/步骤|执行序列|连续动作|依次|一系列|按顺序|\b(?:steps|sequence)\b/,
 children:/子(?:节点|级|层级|孙|树)|根节点|后代|层级结构|节点树|场景树|\b(?:children|descendants|hierarchy|root|subtree)\b/,
 selection:/选中|选区|选定|当前选择|\b(?:selected|selection)\b/,
 existing:/已打开|打开了|哪些场景|什么场景|当前场景|活动场景|已经打开|\b(?:open scenes|active scene|current selection)\b/,
 many:/批量|批次|多[个项组张份处]|成组|整批|成批|同时|[一两二几多\d]+[批组套]|两[份张]|一连串|\b(?:multiple|many|batch|bulk|sets|several)\b/,
 folder:/目录|文件夹|\b(?:folders?|directories|directory)\b/,
 object:/物体|对象|实体|道具|\b(?:objects?|props?)\b/,
 template:/模板|配方|预设层级|\b(?:templates?|recipes?)\b/,
 uid:/资源标识|资源编号|唯一标识|标识符|\b(?:uids?|identifiers?|resource ids?|asset ids?)\b/,
 resource:/资源|文件|后缀|扩展名|res:\/\/|\b(?:resources?|files?)\b/,
 dependencies:/依赖|引用|\b(?:references?|depend|dependency|dependencies)\b/,
 impact:/影响|反向依赖|被引用|谁在用|谁用到|\b(?:affected|impact|dependents|depend on)\b/,
 executable:/可执行文件|二进制文件|引擎路径|安装路径|\b(?:executables?|binaries|binary|exe)\b/,
 invalid:/失效|损坏|缺失|无效|断掉|缺少|重复|断链|丢失|\b(?:broken|duplicate|invalid|missing)\b/,
 install:/安装|添加|装上|\binstall\b/,
 reload:/重新加载|重载|热更|重启|刷新|\b(?:reload|restart)\b/,
 custom:/自定义|扩展工具|项目扩展|工具扩展|\b(?:custom|extension|extensions)\b/,
 invoke:/执行|调用|运行|\b(?:invoke|execute|run|call)\b/,
 alert:/对话框|弹窗|提示框|弹出窗口|弹框|\b(?:dialog|dialogs|popup)\b/,
 respond:/确认|同意|拒绝|取消|关闭|\b(?:confirm|dismiss|accept|cancel)\b/,
 camera:/视口|镜头|视角|摄像机|相机|机位|\b(?:camera|views?|viewport)\b/,
 orientation:/对准|对着|对焦|转向|瞄准|朝向|位置|角度|方向|看向|旋转|\b(?:rotation|orientation|position|look at)\b/,
 model:/模型|资产|网格|\b(?:mesh|assets?|models?|glb)\b/,
 blender:/建模|搅拌机|\bblender\b/,
 size:/尺寸|大小|长度|单位|比例尺|\b(?:size|units?|dimensions?|scale)\b/,
 task:/任务|作业|请求|回执|\b(?:job|task|receipt|request)\b/,
 export:/导出|输出模型|\bexport\b/,
 integrity:/完整|损坏|清单|一致性|\b(?:manifest|integrity|checksums?|hashes)\b/,
 verify:/核对|验证|检查|核验|校验|损坏|符合|\b(?:verify|check|validate|matches)\b/,
 release:/发布|产物|构建|发行|导出(?:包|文件|目录|结果)|\b(?:artifacts?|release|build|exported)\b/,
 functionTime:/最慢|慢函数|速度慢|拖慢|耗时|消耗|执行时间|花时间|耗费|开销|热点|分析性能|性能分析|\b(?:expensive|slow|slowest|timings?|time|cost|performance|profiling|profiler)\b/,
 track:/逐帧|每帧|每一帧|每个物理帧|每个帧|每次物理|\b(?:every tick|each tick|each frame|every frame|tick by tick)\b/,
 trace:/轨迹|跟踪|采样记录|\btraces?\b/,
 bug:/故障|错误现场|缺陷|问题|异常|\b(?:bugs?|issue|failure)\b/,
 evidence:/证据|线索|取证|留证|现场信息|复现步骤|\b(?:evidence|repro steps|reproduction steps)\b/,
 retest:/复测|回归验证|失败用例|重新验证|再次验证|\b(?:retest|failed test|regression check)\b/,
 fix:/修复|修好|修补|纠正|改错|修正|\b(?:repair|fix|fixed|retest)\b/,
 network:/联机|多人|多端|同步|网络|\b(?:network|multiplayer|peers?|sync)\b/
};

// Keep mixed-case technology names intact while splitting method names.
export function splitIdentifiers(text){
 return text.normalize('NFKC')
  .replace(/\b(?:webm|omnisharp|csharp|netcoredbg|classdb|gdunit4|opengl|enet|gdscript)\b/gi,s=>s.toLowerCase())
  .replace(/([23]D)([A-Z])/g,'$1 $2').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
  .replace(/\bc\s*#/g,'csharp').replace(/([23])[- ]d\b/g,'$1d').replace(/([a-z])([23]d)\b/g,'$1 $2');
}
export function concepts(query){
 const text=splitIdentifiers(query).replace(/[_-]/g,' ');
 const seen=new Map();
 for(const [key,pattern]of Object.entries(vocabulary)){
  const term=pattern.exec(text)?.[0];
  if(term)seen.set(key,term);
 }
 // These are ranking hints. Only the caller's visible rows can consume them.
 const hints=new Map();
 function suggest(route,weight,...terms){
  if(!route||weight<=(hints.get(route)?.weight??0))return;
  hints.set(route,{weight,terms:[...new Set(terms.filter(Boolean))]});
 }
 const first=keys=>keys.split(' ').find(k=>seen.has(k));
 const has=keys=>!!first(keys);
 function select(keys,choices,weight=1){
  const topic=first(keys);
  if(!topic)return;
  for(const [actions,route]of choices){
   const action=first(actions);
   if(!action||seen.get(action)===seen.get(topic)&&action!=='stack')continue;
   suggest(route,weight,seen.get(topic),seen.get(action));
   return;
  }
 }
 function pair(subject,action,route,weight=1){
  const topic=first(subject),verb=first(action);
  if(topic&&verb)suggest(route,weight,seen.get(topic),seen.get(verb));
 }
 const editor=has('editor')&&!/without (?:an? )?editor|不(?:用|开|需要)编辑器/.test(text);
 const game=has('game role'),debug=has('debug');
 const context=editor?'editor':'runtime';
 const run=editor?'editor':'game';
 if(editor&&has('script')&&/(?:看|阅读|打开|查看).{0,6}脚本|\b(?:open|read|view) (?:the )?(?:editor )?script\b/.test(text)&&!has('logs')&&!/选区|选中|语法|报错|错误|警告|性能|耗时|执行|运行|输出|光标/.test(text)){
  suggest('workshop.script',1.1,seen.get('editor'),seen.get('script'));
 }
 if(editor&&has('node')&&/选的(?:是)?哪|选了谁|选中的是|当前选中|选了什么|\b(?:current selection|which node is selected)\b/.test(text)&&!has('write drop')){
  suggest('workshop.state',1.24,seen.get('editor'),seen.get('node'));
 }
 if(has('inventory')&&/(?:正在|当前|已在)运行的游戏|(?:开着|在跑)的游戏|\b(?:active|running) games\b/.test(text)&&!has('node record network snapshot logs')){
  suggest('runtime.instances',1.28,seen.get('inventory'),seen.get('game')??'games');
 }
 // Prefer the destination over whichever product happened to be named first.
 const toBlender=/(?:到|给|至|回|进|入|→|>|\bto|\binto)\s*(?:blender|建模|搅拌机)/.test(text);
 const toEngine=/(?:到|给|至|进|入|→|>|\bto|\binto)\s*(?:godot|引擎|游戏|场景|game|engine)/.test(text);
 if(toBlender||toEngine&&(has('blender')||has('model')&&!/已导入|导入好的|已有模型/.test(text))){
  suggest(toBlender?'blender.receive':'blender.send',1.8,toBlender?'Godot → Blender':'Blender → Godot');
 }else if(has('blender')){
  select('blender',[['task','blender.job'],['export','blender.export'],['size selection','blender.inspect'],
   ['ready binding','blender.status']],1.25);
 }
 // The same size question may refer to a GLB file or a placed asset.
 if(has('model')&&has('size')&&!has('export compare')){
  if(!game&&!editor)pair('model','verify','blender.validate',.85);
  if(game||has('scene'))pair('model','size','world.asset',1.05);
 }
 if(has('model')&&/访问器|accessors?/.test(text))pair('model','verify','blender.validate',1.16);
 if(/穿模|穿墙|穿插|重叠|intersect(?:ing|ions?)?|overlap(?:ping)?/.test(text)&&has('model role object')){
  suggest('world.overlap',1.1,seen.get(first('model role object')));
 }

 // A signal binding and a runtime event subscription have distinct lifecycles.
 if(has('signal event')&&has('listen')){
  select('signal event',[['disconnect stop drop','runtime.unwatch_signal'],['history inventory','runtime.events'],['listen','runtime.watch_signal']]);
 }else if(has('signal')){
  select('signal',[['disconnect','signal.disconnect'],['inventory','signal.list'],['history','runtime.events'],
   ['view','signal.list'],['binding','signal.connect']]);
 }
 if(has('node')&&has('event signal')&&!has('listen history binding disconnect')&&
    /能(?:发出|触发)|支持哪些|可用|\b(?:emit|available|supported|exposes?)\b/.test(text)){
  pair('node','event signal','signal.list',1.18);
 }
 // Source-code navigation and debugger actions share terms such as 'variable'.
 if(!debug&&!has('docs')){
  if(!has('node')||has('language symbols'))pair('rename','symbols method variable language','lsp.rename',1.25);
  pair('reference','variable script method language symbols','lsp.references',1.12);
  if(has('declaration')&&/文件|文本|跨文件|项目|project|files?|text/.test(text)&&has('view')){
   suggest('project.search',1.18,seen.get('declaration'),seen.get('view'));
  }else pair('declaration','method symbols variable','lsp.definition',.86);
  if(!has('role')||has('language'))pair('method','signature','lsp.signature',.83);
  pair('inventory','symbols','lsp.symbols',.82);
  pair('language','stop drop','lsp.shutdown',1.1);
  pair('language','logs','lsp.diagnostics',.95);
  if(has('language script method symbols')&&/补全|候选|续写|自动完成|点号后|\b(?:completions?|autocomplete|suggest(?:ions?)?|after (?:a |the )?dot)\b/.test(text))suggest('lsp.completion',.99,seen.get(first('language script method symbols')));
  if(has('method script language variable')&&/悬停|悬浮|鼠标下|光标下|hover|under cursor/.test(text)){
   suggest('lsp.hover',.85,seen.get(first('method script language variable')));
  }
 }
 if(has('sourceLine')&&/中断|停在|停住|停下|停一停|断住|断下|断点|\b(?:break|pause|stop)\b/.test(text)){
  suggest('debug.breakpoints',1.3,seen.get('sourceLine'));
 }
 if(has('language')&&/连通|在线|联通|就绪|端口|\b(?:reach(?:able)?|ready|connectivity|online|available|ping)\b/.test(text)&&!has('stop')){
  suggest('lsp.ping',.95,seen.get('language'));
 }
 if(has('debug')){
  select('debug',[['stack','debug.stack'],['variable','debug.vars'],['evaluation','debug.eval'],['stepping','debug.step'],
   ['resume','debug.continue'],['pause','debug.pause'],['thread','debug.threads'],['attach','debug.attach'],
   ['logs','debug.output'],['stop disconnect','debug.disconnect'],['ready','debug.probe'],['start','debug.launch']],1.15);
  if(has('instances')&&has('binding attach')&&!has('disconnect'))pair('debug','binding attach','debug.attach',1.38);
  if(has('breakpoint')&&has('drop create write')&&!has('thread variable'))pair('breakpoint','drop create write','debug.breakpoints',1.4);
  if(has('method')&&/经过|怎样走到|怎么到|怎么进|调用顺序|\b(?:led to|leading to|brought|got (?:us|me) here|callers?|called|call path)\b/.test(text))pair('debug','method','debug.stack',1.32);
 }
 if(/\bdetach\b|脱离调试|解除附加/.test(text))suggest('debug.disconnect',1.05,'detach');
 if(has('method script')&&has('functionTime')&&!has('language')){
  pair('method script','functionTime','review.functions',1.22);
 }
 if(has('expression')&&!debug)pair('expression','script editor game invoke',context+'.eval',1);
 const scriptCall=has('script')&&has('invoke')&&has('game editor')&&/上下文|代码段|脚本片段|\b(?:await|context|snippet)\b/.test(text);
 if(scriptCall&&!debug)pair('script','invoke',context+'.eval',1.18);
 if(has('script')&&!has('plugin')&&/重载|热更|不(?:用|需要)?重(?:启|开)|hot reload|hot swap/.test(text)){
  suggest('runtime.reload_script',1.22,seen.get('script'));
 }
 if(has('method')&&has('role')&&!has('reference language debug functionTime'))pair('method','invoke signature','runtime.call',.8);

 if(has('node')&&!has('signal plugin data property template')&&!has('parent')){
  select('node',[['drop','node.delete'],['create','node.create']],.78);
 }
 // Concrete node classes often appear without the word "node". Keep the
 // original spelling so mixed-case class names still carry the suffix.
 const nodeClass=/\b(?:(?:Node|Camera|Sprite|AnimatedSprite|AudioStreamPlayer|MeshInstance|MultiMeshInstance|Area|StaticBody|RigidBody|CharacterBody|CollisionShape|CollisionPolygon|RayCast|ShapeCast|NavigationAgent|NavigationRegion|Marker|Path|PathFollow|DirectionalLight|GPUParticles|CPUParticles)[23]D|Label3D|PointLight2D|SpotLight3D|OmniLight3D|AnimationPlayer|AnimationTree|AudioStreamPlayer|Label|Button|Timer|CanvasLayer|Control|Panel|ProgressBar|HBoxContainer|VBoxContainer|TextureRect)\b/.exec(query)?.[0];
 if(nodeClass&&has('create')&&!has('resource script signal template plugin')){
  suggest('node.create',1.16,nodeClass,seen.get('create'));
 }
 if(has('object')&&/根下|根节点|在根|root/.test(text))pair('object','create','node.create',.86);
 if(has('parent')&&(!has('create')||/更换|改|换|移|挪|变更|new parent|reparent/.test(text))){
  suggest('node.reparent',.83,seen.get('parent'));
 }
 const gameSpeed=/(?:游戏|时间)(?:的)?(?:运行|流逝|播放)?速度|\b(?:game speed|time scale)\b/.test(text)&&!has('node');
 if(gameSpeed)suggest('runtime.timescale',1.17,seen.get('game')??'time scale');
 if(!gameSpeed&&has('property')&&!has('signal reference debug language rename')&&(!has('camera')||has('node')||nodeClass)&&
    (has('node data')||has('role')&&!has('screen spatial'))){
  // Short verbs in Chinese are meaningful with a property as the object.
  // Keep them local to this case so e.g. a script reader is not a writer.
  const live=!editor&&(game||!has('node'));
  const read=seen.get('view')??/读(?!档)|取值|查(?!错)|只看/.exec(text)?.[0];
  const write=seen.get('write')??/改(?!过|动记录|了什么|了哪些)|写(?!过|法)|设值/.exec(text)?.[0];
  const historical=read&&/(?:修改|更改|设置|调整|更新|写入|改)(?:前|后|过|完|的)|\b(?:updated|modified|changed|previous|original)\b/.test(text);
  const readOnly=historical||/只读|仅(?:查|看|读)|(?:不要?|不用|不需要|无需|别|勿|禁止)(?:再|去)?(?:写|改|修改|更改|设置|调整)|\b(?:read only|without (?:changing|writing|modifying)|(?:do not|don['’]t|never) (?:write|edit|change|set|modify))\b/.test(text);
  if(write&&!readOnly)suggest(live?'runtime.set_prop':'node.set_prop',1.23,seen.get('property'),write);
  else if(read||readOnly)suggest(live?'runtime.get_prop':'node.get',1.05,seen.get('property'),read);
 }
 if(has('node')&&has('scene')&&has('inventory')&&!has('signal property')){
  suggest(game&&!editor?'runtime.tree':'scene.tree',.83,seen.get('node'),seen.get('scene'),seen.get('inventory'));
 }
 if(has('node scene')&&/离线|静态|offline|statically/.test(text))pair('node scene','view inventory','project.inspect',1.15);
 if(!has('project')&&/重做|重新执行已撤销|\bredo\b/.test(text))suggest('editor.redo',1.12,'redo');
 if(/事务|transaction/.test(text)&&/回滚|回退|还原|撤销|roll ?back|revert/.test(text))suggest('project.rollback',1.1,'rollback');
 if(has('plugin')&&!has('bridge')){
  select('plugin',[['inventory ready','project.addons'],['drop install','project.addon'],
   ['reload','workshop.plugin'],['start stop',editor?'workshop.plugin':'project.addon']],1.27);
 }
 if(has('custom'))select('custom',[['invoke','workshop.invoke'],['inventory view','project.extensions']],1.12);
 if(has('template'))select('template',[['inventory view','project.recipes'],['create editor',editor?'workshop.recipe':'project.recipe']],1.25);
 if(has('alert'))pair('alert','respond','workshop.respond',1.1);
 if(has('uid'))pair('uid','many','project.uid_batch',1.32);
 const versionChange=/跨版本|升级|版本差异|版本变[化更]|\b(?:upgrade[ds]?|versions|version changes?|migration)\b/.exec(text)?.[0];
 const api=/引擎方法|引擎接口|\b(?:api|classdb|engine (?:methods?|classes|properties|functions?))\b/.exec(text)?.[0];
 if(api&&versionChange)suggest('project.api_diff',1.24,api,versionChange);
 else if(/\bgodot\s*3\b/.test(text)&&/(?:到|升级|迁移|\b(?:to|into|convert(?:ing)?|migrate|upgrade)\b)/.test(text)&&/(?:godot\s*|到|to\s*)4\b/.test(text)){
  suggest('project.migrate',1.22,'Godot 3','Godot 4');
 }
 if(has('dependencies'))pair('dependencies','invalid','project.audit',1.05);
 if(has('resource scene'))pair('resource scene','impact','project.impact',1.23);
 if(/资源图|(?:引用|依赖)(?:关系)?图|依赖网络|(?:reference|resource|asset|dependency) graph/.test(text)){
  suggest('project.index',.89,seen.get(first('resource dependencies'))??'graph');
 }
 const engines=/引擎|编辑器|godot|\b(?:engines?|editors?)\b/.exec(text)?.[0];
 const installed=/已安装|安装版本|本地安装|本机安装|装了|安装了|\b(?:installed|installations?)\b/.exec(text)?.[0];
 if((has('executable')&&/godot|本地|本机|引擎|\b(?:installed|local|engine)\b/.test(text)||engines&&installed)&&!has('export release plugin bridge')){
  suggest('project.engines',1.2,seen.get('executable')??installed,engines);
 }
 if(has('project')&&/哪里|在哪|何处|查找|寻找|搜索.*工程|find projects/.test(text)&&!has('resource script dependencies')){
  suggest('project.discover',.74,seen.get('project'));
 }
 if(has('resource')&&/res:\/{2}|后缀|扩展名|枚举|列出.*资源|\.tscn.*(?:列表|清单)/.test(text)){
  pair('resource','inventory folder view','resource.list',1.15);
 }
 if(has('children')&&!has('create write parent signal property model')&&(has('view inventory')||game||editor)){
  suggest(game&&!editor?'runtime.tree':'scene.tree',.98,seen.get('children'),seen.get(run));
 }
 if(has('many')&&has('object node')&&!has('model data plugin')){
  pair('object node','write create drop','workshop.batch',1.15);
 }
 if(has('scene')&&/挂(?:上|成|到|子)|作为子|子场景|场景实例|实例化|packedscene|child scene/.test(text)&&!has('view')){
  if(/挂|嵌入|实例化|放置|插入|添加|作为|引入|instantiate|link|insert/.test(text))suggest('workshop.instance',1.15,seen.get('scene'));
 }
 if(!has('blender')&&has('selection'))pair('selection','view existing','workshop.state',.83);
 pair('camera','orientation','editor.camera',.95);

 if(has('snapshot')&&!editor&&!has('screenshot')){
  select('snapshot',[['drop','runtime.drop_snapshot'],['restore','runtime.restore'],
   ['inventory','runtime.snapshots'],['view',/保存好|保存过|saved state/.test(text)?'runtime.restore':'runtime.snapshots'],
   ['save create capture','runtime.snapshot']],1.35);
 }
 if(has('save')&&/游戏状态|运行状态|运行时状态|game state/.test(text)&&!has('inventory restore')){
  suggest('runtime.snapshot',1.05,seen.get('save'));
 }
 if(!editor&&has('game role')&&has('data ready')&&
    /留.{0,2}底|保留.{0,5}以便|记下.{0,7}(?:恢复|回退|回来)|\b(?:keep|preserve|store)\b.*\b(?:restore|revert|rollback)\b/.test(text)){
  suggest('runtime.snapshot',1.25,seen.get(first('game role')),'snapshot');
 }
 if(has('steps')&&has('input assertion game')&&!has('button movie record')){
  pair('steps','input assertion game','runtime.test',1.3);
 }else if(has('assertion')&&!has('button frame wait'))suggest('runtime.assert',1.23,seen.get('assertion'));
 else if(has('wait')&&!scriptCall&&!has('network frame debug'))suggest('runtime.wait',1.18,seen.get('wait'));
 if(has('expression')&&has('script')&&!has('editor debug language'))suggest('runtime.eval',1.05,seen.get('expression'));
 if(has('pid')&&!has('blender debug')&&(/渲染器|启动状态|详情|端口|renderer|details/.test(text)||
    has('game editor')&&has('view ready')&&!has('inventory many')&&!/\b(?:pids|processes|instances|games)\b/.test(text))){
  suggest(context+'.status',1.3,seen.get('pid'));
 }
 if(has('project')&&!game&&!has('script resource plugin')&&/打开|开(?:个|一个)?工程|编辑项目|进入编辑|进入工程/.test(text)){
  suggest('editor.launch',.92,seen.get('project'));
 }
 if(!editor&&/主场景|main scene|入口场景/.test(text)&&!has('view')&&/运行|播放|跑起来|跑游戏|启动(?:游戏|项目|主场景)|launch|run|play/.test(text)){
  suggest('runtime.launch',1.15,seen.get('scene'));
 }
 if(has('performance')&&!has('script method trace track')&&(!has('frame')||!has('until'))){
  select('performance',[['marker','runtime.profile_mark'],['stop','runtime.profile_stop'],
   ['ready',has('timing')?'runtime.profile_status':'runtime.perf'],['start','runtime.profile_start']],1.18);
  if(!has('marker stop ready start')&&has('frame')&&/毫秒|慢帧|耗时|卡顿|\b(?:ms|hitches|frame times?)\b/.test(text)){
   pair('performance','frame','runtime.profile',1.17);
  }else if(!has('marker stop ready start')&&/采集|采样|\b(?:collect|sample)\b/.test(text)){
   suggest('runtime.profile',.86,seen.get('performance'));
  }
  if(has('inventory')&&has('frame')&&has('history')&&!has('stop start')){
   pair('performance','history','runtime.profile_status',1.3);
  }
 }
 if(has('input')&&has('replay')&&!has('movie bug evidence')&&seen.get('replay')!=='again'){
  pair('input','replay','runtime.replay',1.23);
 }
 if(has('record')&&!has('movie performance signal event trace track')&&(has('input')||!has('script project'))){
  const inspect=/有没有|是否已|多少条|多少次|how many|still recording/.test(text);
  const playback=/播放|再注入|重新注入|重播|\b(?:play|reinject)\b/.test(text);
  if(inspect&&has('input'))pair('record','input','runtime.record_status',1.32);
  else if(playback&&!has('stop')&&has('input'))pair('record','input','runtime.replay',1.25);
  else select('record',[['stop','runtime.record_stop'],['ready','runtime.record_status'],['replay','runtime.replay'],
    ['start input','runtime.record_start']],1.27);
 }
 if(has('button')){
  const obstacle=text.match(/(?:点|按|碰|触摸)不|无效|遮挡|挡住|无法点击|截断|裁(?:切|掉|剪)|过小|太小|blocked|disabled|unreachable|clipped|unclickable/)?.[0];
  if(obstacle)suggest('world.ui_audit',1.15,seen.get('button'),obstacle);
  else if(!/无法|测试|断言|test|assert/.test(text))select('button',[['inventory','runtime.ui_tree'],['click','runtime.ui_click']],.98);
 }
 if(has('node')&&/孤儿|孤立|泄漏|泄露|\borphans?\b/.test(text))suggest('review.memory',1.18,seen.get('node'));
 if(has('frame')&&!debug){
  const boundary=seen.get(first('until wait event'))??((has('game role')||/等|停|何时|\bwhen\b/.test(text))&&text.match(/落地|触地|到达|碰到|触发|出现|消失|\b(?:lands|arrives|appears)\b/)?.[0]);
  if(boundary)suggest('runtime.step_until',1.15,seen.get('frame'),boundary);
  else if(!has('capture performance record movie trace track network instances')&&
          !/动画|曲线|帧率|镜头|截图|平均|\b(?:animation|timeline|fps|average|keyframes?)\b/.test(text)){
   const advance=/(?:单步|步进|往前|向前|推进|前进|走|跑|执行|运行)\s*(?:走|跑)?\s*(?:[一两二三四五六七八九十百几\d]+\s*个?\s*)?(?:物理|处理|逻辑)?帧|\b(?:advance|step|move forward|run|play)\s*(?:forward\s+)?(?:\d+|one|two|three|a few|several)\s+(?:(?:physics|process)\s+)?(?:ticks?|frames?)\b/.exec(text)?.[0];
   if(advance)suggest('runtime.step',1.22,advance);
  }
 }
 if(has('track')&&/状态|记录|记下|跟踪|属性|保存|采集|跟随|state|record|track|sample/.test(text)&&!has('network')){
  suggest('qa.trace',1.15,seen.get('track'));
 }
 if(has('trace'))pair('trace','compare','qa.compare_trace',1.28);
 if(has('instances')&&(has('many')||/两(?:端|个|台)|同步|同一时间|\b(?:two|both|in sync)\b/.test(text))&&has('stepping compare frame')&&!debug){
  suggest('qa.lockstep',has('frame')?1.4:1.1,seen.get('instances'),seen.get(first('frame many compare stepping')));
 }
 if(has('game')&&/(?:分之|倍速|两倍|慢[动作放]|加速|放慢|时间流速|x speed|slow motion)/.test(text)){
  suggest('runtime.timescale',1.05,seen.get('game'));
 }
 if(has('data')&&has('many')&&!has('write'))pair('data','many','world.observe',.86);
 if(has('spatial'))pair('spatial','role object node model','world.nearby',1.1);
 if(has('screen')&&!has('capture button'))pair('screen','pick','world.screen',1.18);
 if(/^\s*(?:碰撞|collision)\s*$/.test(text))suggest('world.overlap',.15,text.trim());
 if(has('route')){
  if(has('two three'))select('route',[['two','world.route2d'],['three','world.route']],1.25);
  else if(!/导航网格|navmesh|nav mesh/i.test(text))suggest('world.route',.33,seen.get('route'));
 }
 if(has('capture screenshot')&&!has('model')){
  const batch=has('many folder')||/多方向|多角度|多视角|各个角度|不同角度|不同方向|机位组|成套|一系列|整组|\b(?:screenshots|images|folders|directories)\b/.test(text);
  if(batch)suggest(has('compare')?'review.compare':'review.views',1.34,seen.get(first('capture screenshot')),seen.get(first('many folder compare')));
 }
 if(has('capture')&&!has('movie model snapshot')&&!/多角度|多机位|multiple/.test(text)){
  const group=editor||/视口|viewport/.test(text)&&!game?'editor':'runtime';
  if(has('compare'))suggest(group+'.compare',1.1,seen.get('capture'),seen.get('compare'));
  else if(editor||game)suggest(group+'.capture',.70,seen.get('capture'),seen.get(run));
 }
 if(has('screenshot')&&has('compare')&&editor)select('screenshot',[['compare','editor.compare']],.86);
 if(has('scene')&&!has('snapshot script node capture template impact dependencies')){
  if(/(?:未|没(?:有)?)(?:保存|存盘|存到|存下|存过)|unsaved|dirty scene/.test(text)){
   suggest('editor.status',1.2,seen.get('scene'));
  }else if(has('existing')&&!has('save')&&(has('inventory view selection')||/打开了|什么场景|已打开|open scenes/.test(text))){
   suggest('workshop.state',1.28,seen.get('scene'),seen.get('existing'));
  }else if(has('open')&&/打开.*保存(?:好|过|的)|open.*saved/.test(text)){
   pair('scene','open','editor.open_scene',1.35);
  }else select('scene',[['save','editor.save_scene'],['open','editor.open_scene']],.9);
 }
 if(has('bug'))pair('bug','logs capture evidence','qa.bug',1.24);
 if(has('fix retest'))pair('fix retest','bug verify replay write','qa.repair',1.23);
 if(has('replay')&&!has('record movie')&&/探索|试玩|跑图|路点|\b(?:exploration|waypoints?|playtest)\b/.test(text)){
  suggest('qa.replay',1.12,seen.get('replay'));
 }
 const phone=/手机|真机|安卓设备|\b(?:handsets?|phones?|adb)\b|(?:android|安卓)\s*(?:devices?|设备)/.exec(text)?.[0];
 if(/安装(?!包)|部署|\b(?:install|deploy)\b/.test(text)&&(phone||/\bdevice\b/.test(text))){
  suggest('build.deploy',1.12,'device');
 }else if(phone&&!has('export release')&&(has('view inventory binding')||/连着|已连|插上|接了|几台|在线|\b(?:connected|attached|available|devices?)\b/.test(text))){
  suggest('build.devices',1.16,phone,seen.get(first('view inventory binding')));
 }
 if((has('release export')||has('integrity'))&&!has('model script')){
  if(has('integrity')&&has('create')&&!has('verify'))suggest('build.manifest',1.18,seen.get('integrity'),seen.get('create'));
  else if((has('release')||has('integrity'))&&has('verify')&&!/插件|操作|角色|场景|依赖|节点/.test(text)){
   suggest('build.verify',1.15,seen.get(first('release integrity')),seen.get('verify'));
  }
 }
 if(/webm\b|无声|无音轨|不带声音|不含音频|silent clip|silent video/.test(text)&&has('movie capture')){
  suggest('review.clip',1.27,'webm');
 }
 if(/网页|浏览器|\bbrowser\b/.test(text)&&/打包|打成|导出|能玩|发布|build|package|export/.test(text)&&!/预览|服务器|本地|preview|locally/.test(text)){
  suggest('build.export',1.17,seen.get('export')??'web');
 }
 // Count controlled game processes. Do not interpret a request about an
 // editor dialog, a desktop window or the UI layout as a game instance.
 if(has('game')&&!has('editor button alert debug blender')&&/窗口|客户端|\bwindows\b/.test(text)){
  pair('game','inventory','runtime.instances',1.17);
 }
 if(has('instances')&&!debug&&!has('network snapshot performance record editor')&&!(has('pid')&&hints.has('runtime.status')&&!has('inventory'))){
  select('instances',[['stop','runtime.stop'],['pid inventory','runtime.instances'],['ready','runtime.status'],['start','runtime.launch']],.86);
  if(/\b(?:which|what|show|list)\b/.test(text)&&/\b(?:instances|clients|processes)\b/.test(text)&&!has('stop start')){
   suggest('runtime.instances',1.18,seen.get('instances'));
  }
 }
 // A generic mention of the game or editor must not override a more specific
 // action such as stopping a recorder or rolling back a snapshot.
 if(has('editor game')&&!has('debug script plugin snapshot performance record signal node button capture movie network custom template blender alert')){
  if(editor&&has('play')&&(game||has('scene project')||!has('ready'))){
   suggest(has('stop')?'editor.stop':'editor.play',.9,seen.get('editor'),seen.get('play'));
  }else if(editor&&has('game')&&has('stop start')){
   suggest(has('stop')?'editor.stop':'editor.play',.88,seen.get('editor'),seen.get('game'));
  }else{
   select(run,[['logs',context+'.logs'],['ready',context+'.status'],['pause resume','runtime.pause'],
    ['stop',editor?'editor.quit':'runtime.stop'],['start',context+'.launch']],.78);
  }
 }
 // Built-in signal names often replace the noun "signal" in short requests.
 const eventName=/\b(?:pressed|toggled|button down|button up|timeout|area entered|body entered|value changed|text changed|item selected|animation finished)\b/.exec(text)?.[0];
 if((eventName||has('signal'))&&has('binding')&&has('inventory')&&!has('listen')){
  suggest('signal.list',1.33,eventName??seen.get('signal'),seen.get('binding'));
 }
 return hints;
}
