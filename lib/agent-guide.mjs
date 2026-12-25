// R4 guidance is local and descriptive. Never run tools, read a project,
// or include free-form extension text when rendering a guide.
import {withGuidance} from './guidance.mjs';
import {tools} from './toolbox.mjs';
import {intentLabel} from './discovery-search.mjs';
import {capabilityDirectory} from './discovery-support.mjs';

// Put the task first. Parameter definitions and exact operation names are
// already in the schema, so avoid repeating long enumerations here.
const descriptions={
 doctor:'Start here for Godot project, version, addon or bridge issues. Pass project_path.',
 script_check:'Check a GDScript file before running it. Returns headless parser diagnostics by line.',
 editor_launch_or_status:'Connect to the editor, open scenes, refresh files, play or check logs. Launch defaults to writable. Use wait=true and read_only=true for protected inspection.',
 editor_scene_tree:'Resolve node paths and inspect transforms in the edited scene before changes.',
 editor_mutate_node:'Inspect or edit nodes, properties and signals. Parent "." is the root. Undo/redo live changes and save explicitly.',
 editor_capture:'Verify layout in a 2D/3D editor viewport or compare screenshots. pos and look_at/rot move the 3D camera.',
 editor_eval:'For custom editor automation run trusted GDScript with editor, scene and ctx. Prefer structured tools for routine edits.',
 runtime_launch:'Start a playable game with a temporary bridge. Use wait=true for tests and a unique instance for each client.',
 runtime_stop:'End a controlled playtest and wait for exit. Target one instance. all=true stops every active game.',
 runtime_inspect:'Find active games. Check live trees, properties, contacts, rays, signals, logs and frame hitches. Also supports property writes, method calls, script reload, assertions, tests and snapshots. Specify instance.',
 runtime_input:'Reproduce player actions with keys, mouse or sequences. Pair press/release. Record and replay input by physics tick.',
 runtime_ui:'Inspect visible Controls before clicking. Use a unique path, name or text substring in the target game.',
 runtime_time:'Reproduce timing issues with pause, physics/process stepping, step_until, RNG seed or timescale.',
 runtime_capture:'Verify gameplay with a PNG from the current or chosen camera. Compare against a reference using tolerance and max_diff_ratio.',
 runtime_eval:'For custom probes run trusted GDScript inside the target game. Supports await wait_frames(n).',
 lsp_dap:'Navigate code or debug GDScript and C# (language=csharp). LSP positions are zero-based, breakpoint lines one-based. Rename previews edits until apply=true.',
 project:'Find tools via op=catalog, options={query:"task or route"}. Exact route + schema:true shows args. op=search searches files. Inspect dependencies, UIDs and scenes or manage journaled edits, addons and recovery.',
 world:'Diagnose blocked paths, overlapping or floating objects, UI occlusion and multiplayer state in a running game. Pass fields inside options.',
 review:'Trace stutter, memory or audio issues and verify shaders, renders, assets and image regressions. Pass fields inside options.',
 workshop:'Automate editor selection, dialogs, tile painting, animation, plugins and guarded undoable batches. Pass fields inside options.',
 blender:'Check or transfer assets with authenticated live Blender GUI. Verify GLB round trips and scene placement. Pass fields inside options.',
 build:'Check export readiness, package Windows/Linux/Android/Web builds and verify artifacts. Deploy only when authorized. Pass fields inside options.',
 qa:'Reproduce bugs via bounded playtests, UI assertions, multiplayer sessions and trace replay. Verify reversible repairs. Pass fields inside options.'
};
const limited={
 editor_launch_or_status:'Diagnose editor connectivity and logs.',
 editor_mutate_node:'Read node properties, signal connections and resource lists.',
 runtime_inspect:'Inspect game instances, nodes, contacts, properties, performance and logs.',
 runtime_input:'Check recording status.',
 runtime_ui:'Inspect visible game controls.',
 project:'Find tools via op=catalog, options={query:"task or route"}. Exact route + schema:true shows args. op=search searches files. Inspect dependencies and scenes.',
 world:'Inspect navigation, collisions, support and asset placement. Pass fields inside options.',
 review:'Inspect materials. Pass fields inside options.',
 workshop:'Check selection, dialogs and shortcut bindings. Pass fields inside options.'
};
export function describeTools(specs){
 return specs.map(spec=>{
  const name=spec.name.slice(6);
  if(!spec.name.startsWith('godot_')||!Object.hasOwn(descriptions,name))return spec;
  const ops=spec.inputSchema.properties.op?.enum;
  const all=tools.get(spec.name)?.spec.inputSchema.properties.op?.enum;
  const restricted=all&&ops?.length<all.length;
  let description=restricted?limited[name]:descriptions[name];
  if(restricted&&ops.includes('assert'))description+=' Wait for or assert a condition.';
  if(restricted&&ops.includes('input'))description+=' Simulate player input.';
  if(restricted&&ops.includes('ui_click'))description+=' Click a unique target.';
  return description?{...spec,description}:spec;
 });
}

export function instructions(mode,profile,visible){
 const enabled=name=>visible.some(s=>s.name===name);
 const search=mode==='search';
 const catalog=visible.some(s=>s.name==='godot_project'&&s.inputSchema.properties.op?.enum?.includes('catalog'));
 const lines=['Godot R4 ('+profile+'). Specify project_path and target game instance.'];
 if(enabled('godot_doctor'))lines.push(search?'Look up doctor for connection issues.':'Check connections with godot_doctor.');
 if(search)lines.push('Discover tasks in EN/ZH via godot_find. Use godot_dispatch only for authorized exact routes.');
 else if(enabled('godot_toolsets'))lines.push('Check groups via godot_toolsets. Refresh tools/list after changes.');
 else if(catalog)lines.push('Use known tools directly. Discover EN/ZH tasks via godot_project op=catalog options={query:"task"}.');
 if(search||catalog)lines.push('Weak matches auto-retry. Query exact routes with schema:true for args.');
 lines.push('Check passed and evidence alongside ok. Help: godot://guide/quickstart');
 return lines.join(' ');
}

// Only the chapters with usable operations are listed. Recompute on read
// so disabling a group invalidates its prior guide URI immediately.
const base='godot://guide/';
const chapters=[
 ['quickstart','Quick start / 快速入门',
  'Set project_path. Check the project and active game instance. Choose a task below, verify the target before edits and inspect evidence afterwards.',
  '指定工程路径，确认目标工程和游戏实例。按任务选择操作，修改前核对目标，完成后检查证据。',
  'doctor project.catalog editor.status runtime.instances runtime.status'],
 ['capabilities','Available operations / 可用操作'],
 ['editor','Editor / 编辑器',
  'Check the active scene and resolve paths from its tree. Inspect values before editing. Verify changes in the tree or viewport before saving.',
  '确认编辑场景，从场景树取路径。先读取原值，修改后复查场景树或视口，再按需保存。',
  'editor.status workshop.state scene.tree node.get node.create node.set_prop signal.list editor.capture editor.undo editor.save_scene'],
 ['runtime','Live game / 运行时',
  'Reuse the requested instance. For separate test games choose distinct names. Inspect the running scene and compare live values with expectations.',
  '优先使用指定实例。独立测试使用不同实例名，核对运行时场景与预期数值。',
  'runtime.instances runtime.launch runtime.status runtime.tree runtime.get_prop runtime.logs runtime.capture runtime.stop'],
 ['debugging','Debugging / 调试',
  'Check the script and inspect diagnostics first. LSP uses zero-based positions. Breakpoint lines start at 1. Inspect stack and locals while paused.',
  '先检查脚本诊断。语言服务的行列从 0 开始，断点行号从 1 开始。暂停后检查调用栈和局部变量。',
  'script.check lsp.diagnostics lsp.definition debug.probe debug.launch debug.breakpoints debug.stack debug.vars debug.continue'],
 ['testing','Playtesting / 试玩验收',
  'Record initial state and a reproducible input. Check a specific outcome and inspect failures. A successful request can return passed=false.',
  '记录初始状态及可复现的输入，核对明确的预期。请求成功时仍可能返回 passed=false。',
  'runtime.ui_tree runtime.ui_click runtime.input runtime.step runtime.wait runtime.assert runtime.test qa.ui qa.trace qa.replay qa.bug'],
 ['physics','Physics / 物理',
  'Use the live instance. Distinguish gaps under objects, shape intersections and unreachable paths. Check the target body, distances and units.',
  '使用目标游戏实例。区分悬空、形体重叠与路径不可达，核对目标物体、距离和单位。',
  'world.inspect world.support world.overlap world.navigation world.route world.scan runtime.raycast runtime.contacts'],
 ['performance','Performance / 性能',
  'Reproduce the same workload on one instance. Compare frame times and memory over equivalent intervals. Report peaks separately from averages.',
  '在同一实例复现相同负载，按等长区间对比帧耗时与内存，区分峰值和均值。',
  'runtime.perf runtime.profile runtime.profile_status review.functions review.render review.memory'],
 ['blender','Blender / 资产往返',
  'Confirm the authorized GUI and selection before transfer. Check scale, hierarchy, materials and animation on reimport.',
  '传输前核对已授权的图形界面和选区，回读检查缩放、层级、材质与动画。',
  'blender.status blender.inspect blender.audit blender.export blender.validate blender.compare blender.roundtrip'],
 ['build','Builds / 构建',
  'Check platform prerequisites and choose an existing preset. Verify output files and integrity before any authorized deployment.',
  '先检查平台依赖，选择已有预设。核对产物和完整性后才能按授权部署。',
  'build.doctor build.presets build.export build.manifest build.verify build.devices build.deploy'],
 ['troubleshooting','Troubleshooting / 排障',
  'Check the project path, instance and connection. For a timeout, inspect state before retrying any write. Respect scope restrictions.',
  '检查工程路径、实例和连接。写入超时后先确认状态，再决定是否重试。遵守连接权限。',
  'doctor editor.status editor.logs runtime.instances runtime.status runtime.logs'],
 ['examples','Examples / 示例',
  'Each row pairs an operation with its purpose. Use the route for schema lookup when available. Check arguments before calling a tool.',
  '每行列出操作与用途。支持检索时用路由查询参数结构，调用前核对参数。',
  'project.inspect editor.status scene.tree runtime.instances runtime.ui_tree world.support world.overlap runtime.perf runtime.capture']
];
function snapshot(visible){
 const routes=new Set();
 for(const spec of visible){
  const item=tools.get(spec.name);
  if(!item)continue;
  if(spec.name.startsWith('godot_custom_')){routes.add(spec.name);continue}
  for(const op of spec.inputSchema.properties.op?.enum??[null]){
   const route=item.route(op?{op}:{});
   if(typeof route==='string')routes.add(route);
  }
 }
 return routes;
}
const subset=(chapter,routes)=>chapter[4]?.split(' ').filter(r=>routes.has(r));
const enabled=(chapter,routes)=>['quickstart','capabilities','examples','troubleshooting'].includes(chapter[0])||subset(chapter,routes).length>0;
export function guideList(visible){
 const routes=snapshot(visible);
 return chapters.filter(c=>enabled(c,routes)).map(([id,name])=>({uri:base+id,name,mimeType:'text/plain'}));
}
export function guideRead(uri,visible){
 const chapter=chapters.find(c=>base+c[0]===uri);
 if(!chapter)return null;
 const routes=snapshot(visible);
 if(!enabled(chapter,routes))return null;
 const [id,name,en,zh]=chapter;
 const profile=visible.find(s=>s.name==='godot_workshop')?.annotations?.readOnlyHint?'read':'full';
 const label=r=>intentLabel(profile,r);
 if(id==='capabilities'){
  const directory=capabilityDirectory(Array.from(routes,route=>({route,intent:label(route)})));
  const text=Object.values(directory).map(g=>[g.zh+' / '+g.en,...g.operations.map(a=>a.join(' · '))].join('\n')).join('\n\n');
  return {contents:[{uri,mimeType:'text/plain',text:name+' ('+routes.size+')\n'+text}]};
 }
 const lines=[name,en,zh];
 if(id==='examples'&&routes.has('project.catalog')){
  lines.push('Search options / 检索参数');
  for(const [target,query] of [
   ['world.support','椅子腿没挨着地板'],
   ['runtime.perf','show frame rate'],
   ['runtime.capture','抓张图']
  ]){
   if(!routes.has(target))continue;
   lines.push(JSON.stringify({query,limit:3})+' → '+JSON.stringify({query:target,schema:true,limit:1}));
  }
 }
 for(const route of subset(chapter,routes))lines.push(route+' · '+label(route));
 return {contents:[{uri,mimeType:'text/plain',text:lines.join('\n')}]};
}

 // One immutable permission view per server. Dynamic selections pass a
 // fresh list so a change never reuses another toolset's suggestions.
export function advisor(mode,profile,visible){
 const disabled=process.env.GP_GUIDANCE==='off';
 let fixed;
 return {
  hint:(specs=visible)=>disabled?undefined:instructions(mode,profile,specs),
  suggest(route,value,specs=visible){
   if(disabled||route==='project.catalog')return value;
   let current;
   return withGuidance(route,value,key=>{
    if(specs===visible)return (fixed??=snapshot(visible)).has(key);
    return (current??=snapshot(specs)).has(key);
   });
  }
 };
}
