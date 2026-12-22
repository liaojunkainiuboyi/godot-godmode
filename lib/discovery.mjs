// Optional two-tool, stateless discovery. Descriptions are data, never code.
// Work is still submitted via the ordinary authorization and request scheduler.
import {inventory} from './access.mjs';
import {commands,fields,globalOptions} from './commands.mjs';
import {groups} from './studio.mjs';
import {tools} from './toolbox.mjs';
import {invalid} from './config.mjs';
import {optionHints} from './find-options.mjs';

const object=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const aliases={
 'doctor':'连接 诊断 健康 版本 安装',
 'project.docs':'文档 查类 引擎接口 离线 帮助 api documentation',
 'project.api_diff':'版本差异 接口迁移 升级 compatibility changes',
 'project.migrate':'旧项目 迁移 升级 conversion',
 'project.bridge':'插件 安装 连接 更新',
 'project.rollback':'回滚 恢复项目 撤销',
 'project.audit':'审计 依赖 资源 检查',
 'project.batch':'批量 修改 事务',
 'runtime.launch':'启动游戏 运行项目 试玩 多开 暂停启动',
 'runtime.stop':'停止游戏 关闭游戏',
 'runtime.instances':'游戏实例 多开列表',
 'runtime.get_prop':'读取属性 取值 查看属性',
 'runtime.set_prop':'设置属性 写入属性',
 'runtime.step':'步进 帧推进 物理帧 单帧 前进',
 'runtime.input':'输入 发送按键 鼠标',
 'runtime.raycast':'射线 碰撞 命中',
 'runtime.contacts':'碰撞 接触点',
 'runtime.profile':'性能 分析 卡顿',
 'runtime.capture':'游戏截图 截图 画面',
 'runtime.tree':'节点树 运行时场景树',
 'editor.status':'编辑器状态 连接',
 'editor.launch':'启动编辑器 打开编辑器',
 'editor.capture':'编辑器截图 截图',
 'scene.tree':'场景树 编辑器节点',
 'editor.save_scene':'保存场景',
 'editor.open_scene':'打开场景 切换场景',
 'editor.undo':'编辑器撤销 撤销操作',
 'editor.redo':'重做',
 'editor.play':'运行场景 运行游戏',
 'editor.stop':'停止运行',
 'editor.quit':'关闭编辑器',
 'editor.logs':'编辑器日志 控制台',
 'runtime.logs':'游戏日志 运行日志',
 'runtime.snapshot':'运行快照 存档 记录状态',
 'runtime.restore':'恢复快照 读档',
 'runtime.record_start':'录制输入 开始录制 录制操作',
 'runtime.record_stop':'停止录制',
 'runtime.replay':'回放 输入回放 重放 replay',
 'runtime.ui_click':'点击按钮 点击界面',
 'runtime.ui_tree':'控件树 界面树',
 'debug.breakpoints':'断点 调试器 条件断点 debugger breakpoint',
 'debug.launch':'启动调试 调试游戏 debugger',
 'debug.continue':'继续调试 继续运行',
 'debug.vars':'调试变量 变量查看 局部变量',
 'debug.stack':'调用栈 堆栈',
 'debug.step':'单步调试 调试步进',
 'debug.attach':'附加调试',
 'lsp.diagnostics':'代码诊断 语法错误',
 'lsp.references':'查找引用',
 'lsp.definition':'跳转定义',
 'lsp.completion':'代码补全 自动补全',
 'lsp.rename':'重命名 符号重构',
 'node.get':'节点属性 读取节点',
 'node.create':'创建节点 添加节点',
 'node.delete':'删除节点',
 'node.set_prop':'修改节点 节点属性',
 'signal.connect':'连接信号',
 'signal.list':'信号列表',
 'project.import':'导入项目 资源导入',
 'project.search':'查找文件 搜索脚本',
 'project.analyze':'分析项目 项目结构',
 'project.history':'历史记录 事务列表',
 'project.impact':'引用关系 影响分析',
 'project.addons':'插件列表',
 'project.uid':'资源标识',
 'review.shader':'着色器 材质编译',
 'review.render':'渲染分析 渲染性能',
 'world.overlap':'重叠 碰撞 穿模 collision overlap',
 'world.navigation':'导航网格 导航寻路 navmesh',
 'world.route':'三维寻路 路径规划',
 'world.support':'悬浮 支撑 地面',
 'world.peers':'联网 玩家列表',
 'qa.trace':'逐帧 轨迹 跟踪 状态 录放',
 'qa.lockstep':'同步 多实例 逐帧 漂移 分歧',
 'qa.compare_trace':'轨迹对比 差异 分歧',
 'qa.multiplayer':'联机 多人 状态同步 网络',
 'qa.session':'联机测试 多人 启动服务端 客户端',
 'qa.animation':'动画检查 形态键 骨骼 姿态 蒙皮 对比 动画验证',
 'qa.explore':'自主探索 路线 试玩 交互',
 'qa.ui':'界面测试 按钮 输入框 控件',
 'world.observe':'批量读取 属性快照 一致性',
 'world.nearby':'附近 空间查询 碰撞',
 'world.route2d':'二维寻路 2d寻路 路径',
 'world.screen':'屏幕拾取 点选 射线',
 'world.ui_audit':'界面审计 控件 遮挡',
 'blender.send':'联动 发送模型 导入模型 放置 模型替换 发送到godot',
 'blender.receive':'回传 返回模型 发送到blender',
 'blender.roundtrip':'模型往返 双向联动 形态键 材质 保真导出 恢复法线 切线 重叠面 灯光必需 声明 贴图名称 子节点顺序 reconcile',
 'blender.audit':'模型审计 资产预算 模型预算 面数 三角面数 贴图 清点 资产 检查资产 asset budget triangle texture geometry inventory',
 'blender.compare':'模型对比 资产差异 批量验收 批量对比 成组验收 batch glb pairs',
 'blender.status':'建模连接 端口',
 'review.asset_views':'模型外观 模型对照 同机位 渲染对比 多视角 外观验收 GLB render comparison',
 'review.memory':'内存 泄漏 孤立节点 孤儿节点 资源增长 leak orphan',
 'review.audio':'音频 声音 音量 总线 静音',
 'review.movie':'录屏 视频 导出动画 录像',
 'review.waveform':'音频 波形 削波',
 'build.export':'导出 构建 打包 发布 网页 安卓',
 'build.preview':'网页预览 本地预览 跨域',
 'script.check':'脚本检查 语法',
 'world.asset':'模型检查 碰撞 材质',
 'review.materials':'材质 灯光 透明',
 'workshop.animation':'创建动画 驱动动画 编辑动画 关键帧',
 'editor.set_auto_tick':'编辑器自动刷新',
 'editor.reload_fs':'重新扫描文件',
 'editor.camera':'编辑器相机 视角',
 'node.reparent':'重设父节点 移动节点',
 'signal.disconnect':'断开信号',
 'resource.list':'资源列表',
 'editor.compare':'编辑器图像对比',
 'editor.eval':'执行编辑器脚本',
 'runtime.status':'运行状态 游戏状态',
 'runtime.call':'调用方法 运行时方法',
 'runtime.reload_script':'热重载 重新加载脚本',
 'runtime.watch_signal':'监听信号',
 'runtime.unwatch_signal':'取消监听信号',
 'runtime.events':'事件记录',
 'runtime.perf':'性能指标 帧率 占用',
 'runtime.profile_start':'开始性能采集',
 'runtime.profile_status':'性能采集状态',
 'runtime.profile_mark':'性能标记',
 'runtime.profile_stop':'停止性能采集',
 'runtime.snapshots':'快照列表',
 'runtime.drop_snapshot':'删除快照',
 'runtime.wait':'等待条件',
 'runtime.assert':'属性断言',
 'runtime.test':'运行时测试',
 'runtime.record_status':'录制状态',
 'runtime.pause':'暂停游戏 恢复运行',
 'runtime.step_until':'步进到条件',
 'runtime.timescale':'时间倍率 时间缩放',
 'runtime.seed':'随机种子',
 'runtime.compare':'游戏图像对比',
 'runtime.eval':'执行运行时脚本',
 'lsp.ping':'语言服务连接',
 'lsp.symbols':'符号列表',
 'lsp.hover':'悬停提示',
 'lsp.signature':'函数签名',
 'lsp.build':'编译项目',
 'lsp.shutdown':'关闭语言服务',
 'debug.probe':'调试端口状态',
 'debug.eval':'调试求值',
 'debug.disconnect':'断开调试',
 'debug.pause':'暂停调试',
 'debug.threads':'线程列表',
 'debug.output':'调试输出',
 'project.catalog':'操作目录 工具列表',
 'project.extensions':'工具扩展',
 'project.debug_alias':'调试路径别名',
 'project.engines':'引擎清单',
 'project.discover':'查找项目',
 'project.api':'接口查询',
 'project.recipes':'项目模板列表',
 'project.recipe':'项目模板生成',
 'project.mesh_library':'网格库',
 'project.visual_shader':'可视化着色器',
 'project.engine_batch':'引擎批处理',
 'project.uid_batch':'批量资源标识',
 'project.index':'项目索引',
 'project.inspect':'查看文件',
 'project.recover':'恢复事务',
 'project.addon':'插件管理',
 'world.inspect':'场景详情',
 'world.map':'世界地图',
 'world.scan':'空间扫描',
 'world.survey':'环境概览',
 'review.clip':'连续截图 动图',
 'review.functions':'函数耗时 脚本分析',
 'review.views':'多视角 相机组',
 'review.compare':'视觉回归 图像对照',
 'workshop.state':'编辑器工作区',
 'workshop.paint':'绘制地图',
 'workshop.batch':'批量编辑场景',
 'workshop.dialogs':'对话框列表',
 'workshop.respond':'响应对话框',
 'workshop.settings':'编辑器设置',
 'workshop.shortcuts':'快捷键',
 'workshop.plugin':'编辑器插件',
 'workshop.select':'选择节点',
 'workshop.invoke':'调用扩展',
 'workshop.script':'编辑脚本',
 'workshop.code':'代码编辑器',
 'workshop.recipe':'场景模板',
 'workshop.instance':'实例化场景',
 'workshop.install_asset':'安装模型',
 'blender.inspect':'查看模型 选择集',
 'blender.export':'导出模型',
 'blender.validate':'检查模型 验证尺寸',
 'blender.job':'建模任务状态',
 'build.doctor':'构建环境',
 'build.presets':'导出预设',
 'build.patch':'补丁包',
 'build.apk':'安卓包',
 'build.devices':'设备列表',
 'build.deploy':'部署真机',
 'build.manifest':'构建清单',
 'build.verify':'构建校验',
 'qa.converge':'状态收敛',
 'qa.tests':'单元测试 测试框架',
 'qa.replay':'复现路线',
 'qa.bug':'问题记录',
 'qa.test':'回归用例',
 'qa.repair':'修复验证'
};
// Segment Chinese phrases against a domain vocabulary, including terms that
// are common in requests but do not appear in the English command names.
const synonyms={
 'doctor':'连不上 无法连接 检查连接 状态检查 排查 体检 当前版本 health connectivity',
 'editor.status':'编辑器 是否打开 编辑器状态 有没开',
 'editor.logs':'编辑器 报错 错误 编译错误 输出 错误日志',
 'runtime.logs':'游戏 报错 错误 崩溃 日志 运行时错误 控制台 报错信息 打印输出',
 'script.check':'脚本 报错 编译错误 语法错误 解析错误 检查脚本 gdscript validate syntax',
 'lsp.diagnostics':'诊断 脚本错误 代码报错 错误列表 diagnostics',
 'runtime.launch':'打开游戏 启动项目 开游戏 测试运行 双开 多实例 无窗口 无界面 帧率上限',
 'runtime.stop':'关掉游戏 退出游戏 结束游戏 关闭实例',
 'runtime.instances':'列出实例 运行中 实例列表 几个实例',
 'runtime.step':'推进 前进 一帧 走一帧 跑一帧 帧数 物理步 tick advance',
 'runtime.tree':'运行时节点 游戏节点 运行中 游戏场景树',
 'runtime.capture':'游戏 截屏 拍照 游戏画面 截个图 游戏视图 screenshot',
 'runtime.profile':'游戏 帧耗时 帧时间 为什么卡 掉帧 帧率低 性能瓶颈',
 'runtime.input':'按键 模拟输入 模拟按键 移动玩家 鼠标移动 鼠标点击 键盘',
 'runtime.record_start':'录制 开始录 操作过程 录输入',
 'runtime.replay':'播放输入 重播 回放录制 操作复现',
 'runtime.pause':'暂停 继续游戏 恢复游戏',
 'runtime.get_prop':'获取属性 读属性 取属性 属性值 当前值',
 'runtime.set_prop':'写属性 改属性 更改属性 赋值',
 'editor.capture':'编辑器 截屏 视口截图 视口画面 截个图',
 'scene.tree':'场景节点 节点结构 有哪些节点 层级 层次结构 节点列表 场景层级 节点树 场景树',
 'node.create':'新建节点 建节点 创建子节点 加节点 添加子节点',
 'node.delete':'移除节点 删节点 删除子节点',
 'node.reparent':'父节点 改父级 换父级 换父节点',
 'node.set_prop':'节点属性 修改属性',
 'project.discover':'工程名 工程名称 项目名 项目名称 工程信息 项目信息 工程列表 项目列表 项目路径 启动场景 主场景 入口场景 默认场景 project metadata entrypoint',
 'project.inspect':'读文件 场景文件 资源内容 检查文件 文件内容 嵌套场景 展开实例 嵌套节点 嵌套实例 子场景 场景实例 展开场景 nested scenes expand_instances 节点查询 分组统计 节点列 静态筛选 条件筛选 节点计数 模型引用 select group_by',
 'project.audit':'引用丢失 引用失效 丢失资源 缺少资源 缺失资源 依赖缺失 引用错误 找不到资源 依赖检查',
 'project.impact':'资源引用 谁在用 谁用了 被哪些 反向依赖 依赖关系 影响范围',
 'project.docs':'类文档 类参考 方法签名 参数类型 查询接口 类帮助 引擎文档 类库',
 'project.api_diff':'跨版本 不兼容 接口变化 新旧版本 api 差异',
 'project.batch':'批量改 批量替换 批量处理 文件变更 工程事务',
 'project.bridge':'安装插件 更新插件 连接插件 桥接',
 'project.addon':'启用插件 禁用插件 启动插件',
 'project.migrate':'旧工程 升级工程 升级项目 迁移项目 迁移工程',
 'workshop.install_asset':'安装资产 插入模型 碰撞体 生成碰撞 添加碰撞 碰撞形状 碰撞盒 模型实例化 imported mesh collider',
 'workshop.select':'选中节点 选择物体',
 'workshop.state':'当前场景 当前选择 当前选中 选中了 编辑器状态 工作区 编辑器查询 编辑器分组 编辑器节点筛选 select group_by',
 'world.inspect':'运行时查询 运行中节点 分组统计 分组计数 运行时筛选 节点查询 模型来源 资产来源 反查模型 select group_by',
 'world.overlap':'重合 相交 穿插 碰撞重叠 穿透 卡墙',
 'world.support':'悬空 落地 地面接触 离地 漂浮 浮空 接地',
 'world.route':'寻路 通路 通行 可达 绕路 绕障 过不去 通不过 卡住 路径测试 导航路径',
 'world.screen':'屏幕坐标 投影 拾取 屏幕位置',
 'world.observe':'同时读取 多个属性 同帧读取 批量读 状态变化 增量读取 观察属性 多属性',
 'world.ui_audit':'按钮遮挡 焦点 遮挡 裁切 控件大小 触控区域',
 'qa.lockstep':'两个实例 多个实例 同步推进 同步步进 首帧 不同步 分叉 分歧 帧差异 锁步 desync',
 'qa.converge':'状态一致 一致性检查 一致性验证 同步完成',
 'qa.compare_trace':'轨迹差异 轨迹比对 第几帧 首个差异 哪一帧 两份轨迹',
 'qa.explore':'自动试玩 自动探索 探索地图 交互测试 走一遍 开门 交互 不能开 开不了',
 'qa.ui':'界面操作 按钮点击 文字输入 输入文字 表单 点击按钮',
 'qa.session':'启动联机 客户端 服务端 多人游戏 多人测试 模拟联机 组网',
 'qa.animation':'动画丢失 动画对比 动画采样 动作检查 骨骼动画 姿态对比 变形 形态键丢失',
 'qa.tests':'单测 测试套件 执行测试 自动化测试',
 'review.asset_views':'变色 外观差异 渲染差异 图片对照 模型截图 模型渲染 渲染对照 对比图',
 'review.movie':'录像 录制视频 有声 录制游戏 录屏视频 mp4 wav',
 'review.audio':'没有声音 没声音 音效 音源 音乐',
 'review.memory':'泄漏 内存增长 孤儿 孤立',
 'review.functions':'慢函数 函数 性能热点 性能瓶颈 脚本耗时',
 'blender.audit':'清点模型 贴图数 三角面 模型统计 超预算 资源预算',
 'blender.compare':'重导 丢面 面数变化 差异 模型差异 批量检查模型 交付验收 子节点顺序 层级对比 模型层级 hierarchy child order',
 'blender.send':'写回 传入游戏 放进场景 传给引擎 资产放置',
 'blender.receive':'传回 导回 发送给建模 反向导出',
 'build.export':'导出项目 网页版 发布游戏 打包游戏 导出游戏 生成安装包 windows linux android web apk',
 'build.preview':'预览网页 网页运行 浏览器预览 web 预览',
 'build.apk':'安装包签名 校验签名 包名 证书',
 'build.manifest':'校验清单 发布清单 依赖清单 sbom cyclonedx',
 'build.verify':'校验文件 验证清单 检查发布包'
};
for(const [route,words]of Object.entries(synonyms))aliases[route]=[aliases[route],words].filter(Boolean).join(' ');
const lexicon=Array.from(new Set(Object.values(aliases).flatMap(x=>x.match(/\p{Script=Han}{2,}/gu)??[])));
// Weight rare Chinese domain terms above generic verbs without changing the
// exact route and tool-name precedence.
const names=Object.values(aliases);
const specificity=new Map(lexicon.map(term=>[term,1+1/Math.sqrt(names.filter(s=>s.includes(term)).length)]));
function queryTerms(q){
 const result=new Set(terms(q));
 if(/\p{Script=Han}/u.test(q))for(const word of lexicon)if(q.includes(word))result.add(word);
 return [...result];
}
const terms=s=>s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x=>x&&x!=='godot');
function match(q,parts,r){
 if(!q||q==='godot')return 1;
 if([r.route,r.tool,r.tool.slice(6),r.op].includes(q))return 10000;
 let score=0,count=0;
 for(const s of parts){
  const a=r.title.includes(s)?(r.keys.includes(s)?36:18):r.words.split(' ').includes(s)?40:r.words.includes(s)?24:r.help.includes(s)?5:0;
  if(a){score+=a*(specificity.get(s)??1);count++}
 }
 return score>0?score+(count===parts.length?100:0):0;
}
function unpack(spec,route,op){
 if(!Object.hasOwn(commands,route)||spec.name.startsWith('godot_custom_'))return spec.inputSchema;
 const keys=new Set([...globalOptions,...fields(route)]);
 if(spec.name.endsWith('_capture'))keys.add('embed_image');
 if(spec.name==='godot_editor_capture')for(const k of ['pos','rot','look_at'])keys.add(k);
 const properties=Object.fromEntries(Object.entries(spec.inputSchema.properties).filter(([key])=>keys.has(key)));
 const [group,verb]=route.split('.');
 const description=Object.hasOwn(groups,group)?groups[group][verb]:null;
 if(properties.options&&description)properties.options=optionHints(route,description);
 if(description||/^(install|uninstall|status|doctor|script\.|lsp\.|debug\.|runtime\.(launch|stop|instances)|editor\.(launch|quit))/.test(route))delete properties.idempotency_key;
 const required=commands[route].split(' ').filter(k=>k.startsWith('!')).map(k=>k.slice(1)).filter(k=>Object.hasOwn(properties,k));
 if(op){properties.op={type:'string',const:op};required.unshift('op')}
 return {type:'object',properties,required,additionalProperties:false};
}
export function compact(profile,provided=null){
 if(process.env.GP_TOOLSETS&&!provided)throw Error('Choose GP_DISCOVERY=search or GP_TOOLSETS separately');
 const visible=provided??inventory(profile),index=[];
 const add=(spec,op)=>{
  const tool=spec.name,route=tools.get(tool).route(op?{op}:{});
  if(!route||typeof route!=='string')return;
  const [group,verb]=route.split('.');
  const description=groups[group]?.[verb]??spec.description;
  const title=[tool.slice(6),op??'',route].join(' ').toLowerCase();
  index.push({tool,route,op,title,keys:terms(title),words:aliases[route]??'',description,help:description.toLowerCase(),spec});
 };
 for(const s of visible){
  if(!tools.has(s.name))continue;
  const names=s.name.startsWith('godot_custom_')?null:s.inputSchema.properties.op?.enum;
  if(names)for(const op of names)add(s,op);else add(s);
 }
 const read=profile==='read';
 const specs=[
  {name:'godot_find',description:'Find permitted Godot operations by English or Chinese keywords or exact route (e.g. runtime.step). schema=true returns per-operation args and help. Blank query lists by offset.',
   inputSchema:{type:'object',properties:{query:{type:'string',maxLength:160},schema:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:32},offset:{type:'integer',minimum:0}},additionalProperties:false},
   annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  {name:'godot_dispatch',description:'Call one exact route returned by godot_find. Supply args from its schema. The server applies the selected project and permission profile. '+(read?'Read only.':'May modify project or runtime state.'),
   inputSchema:{type:'object',properties:{route:{type:'string'},args:{type:'object'}},required:['route','args'],additionalProperties:false},
   annotations:{readOnlyHint:read,destructiveHint:!read,idempotentHint:false,openWorldHint:profile==='full'}}
 ];
 const table=new Map();
 for(const r of index){
  if(r.tool.startsWith('godot_custom_'))r.route=r.tool;
  if(table.has(r.route))throw Error('Ambiguous discovery route '+r.route);
  table.set(r.route,r);
 }
 function find({query='',limit=6,offset=0,schema=false,...more}={}){
  if(Object.keys(more).length||typeof query!=='string'||query.length>160||typeof schema!=='boolean'||!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>32)invalid('Check query, limit, offset and schema');
  const q=query.trim().toLowerCase(),parts=queryTerms(q);
  const found=index.map(r=>({r,score:match(q,parts,r)})).filter(x=>x.score).sort((a,b)=>b.score-a.score);
  const selected=found.slice(offset,offset+limit).map(({r})=>({
   route:r.route,tool:r.tool,...(r.op?{op:r.op}:{}),description:r.description,
   ...(schema?{args:unpack(r.spec,r.route,r.op)}:{})
  }));
  return {ok:true,profile,available:index.length,count:found.length,items:selected,next_offset:offset+limit<found.length?offset+limit:null};
 }
 function resolve(name,args){
  if(!object(args))invalid('Expected object arguments');
  if(name==='godot_find')return {answer:find(args)};
  if(name!=='godot_dispatch'||typeof args.route!=='string'||!table.has(args.route)||!object(args.args)||Object.keys(args).some(k=>!['route','args'].includes(k)))invalid('Use a permitted route from godot_find');
  const r=table.get(args.route),body={...args.args};
  if(!r.tool.startsWith('godot_custom_')){
   if('op'in body&&(!r.op||body.op!==r.op))invalid('The operation must match the route');
   if(r.op)body.op=r.op;
  }
  return {name:r.tool,args:body};
 }
 return {specs,resolve,find};
}
