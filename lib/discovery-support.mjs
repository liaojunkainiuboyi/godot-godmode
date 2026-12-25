// Classify the current, authorized snapshot, never the global vocabulary.
// A route belongs to one section. No group is emitted until it has a member.
const titles={
 project:['工程与资源','Project and resources'],
 editor:['编辑器与场景','Editor and scenes'],
 code:['脚本与语言服务','Scripts and language services'],
 debug:['断点与调试','Debugging'],
 runtime:['运行时与游戏状态','Runtime and game state'],
 input:['输入、交互与时间','Input, UI and time'],
 physics:['空间、碰撞与导航','Space, physics and navigation'],
 performance:['性能与内存','Performance and memory'],
 media:['画面、音频与资产审查','Media and asset review'],
 workshop:['编辑器工作流','Editor workflows'],
 qa:['测试与多人联机','Testing and multiplayer'],
 blender:['Blender 资产协作','Blender integration'],
 build:['构建、发布与设备','Build, release and devices'],
 extensions:['项目自定义工具','Project extensions']
};
function section(route){
 if(route.startsWith('godot_custom_'))return 'extensions';
 if(/^(runtime\.(perf|profile\w*)|review\.(memory|functions))$/.test(route))return 'performance';
 if(/^(runtime\.(input|record_\w+|replay|ui_\w+|step|step_until|timescale|pause)|world\.ui_audit)$/.test(route))return 'input';
 if(/^(world\.peers|qa\.\w+|runtime\.(test|assert|wait))$/.test(route))return 'qa';
 if(/^(world\.\w+|runtime\.(raycast|contacts))$/.test(route))return 'physics';
 if(/^(review\.\w+|(?:editor|runtime)\.(capture|compare))$/.test(route))return 'media';
 if(/^(script|lsp)\./.test(route))return 'code';
 if(/^(scene|node|signal)\./.test(route))return 'editor';
 const prefix=route.split('.')[0];
 return Object.hasOwn(titles,prefix)?prefix:'project';
}
export function capabilityDirectory(rows){
 const directory={};
 for(const row of rows){
  const key=section(row.route),[zh,en]=titles[key];
  const group=directory[key]??={zh,en,operations:[]};
  // Never repeat free-form project text as if it were a built-in instruction.
  const custom=row.route.startsWith('godot_custom_');
  const labels=custom?['项目自定义操作','Custom project operation']:row.intent.split(' · ');
  group.operations.push([row.route,labels[0],labels[1]??row.route]);
 }
 return directory;
}

// The owning connection supplies this closure. Keep numeric buckets only:
// no free text, paths, hashes, tool names, arguments or execution history.
// Never share across HTTP sessions. Stateless calls use a request-local scope.
export function searchMetrics(mode='session'){
 // Per-connection bit, independent of statistics. Reconnect and toolset
 // changes create a new owner. Stateless calls never assume a prior page.
 let sent=false;
 function reuseDirectory(){
  const reuse=sent&&mode==='session'&&process.env.GP_DIRECTORY==='adaptive';
  sent=true;
  return reuse;
 }
 if((process.env.GP_SEARCH_METRICS??'memory')!=='memory')return {
  reuseDirectory,count(){}, snapshot:()=>({mode:'off'})
 };
 const total={mode,queries:0,initial_low:0,initial_empty:0,retries:0,expanded:0,
  recovered_from_empty:0,first_changed:0,final_empty:0,final_low:0};
 const weakLanguage={zh:0,en:0,mixed:0,other:0};
 const weakCategories={};
 return {
  reuseDirectory,
  count(query,primary,found,recovery){
   if(!query.trim()||recovery.reason==='browse')return;
   total.queries++;
   if(!primary.length)total.initial_empty++;
   if(primary[0]?.confidence==='low')total.initial_low++;
   if(!primary.length||primary[0].confidence==='low'){
    const zh=/\p{Script=Han}/u.test(query),en=/[a-z]/i.test(query);
    weakLanguage[zh?(en?'mixed':'zh'):(en?'en':'other')]++;
    const key=found.length?section(found[0].r.route):'unmatched';
    weakCategories[key]=(weakCategories[key]??0)+1;
   }
   if(recovery.attempted){
    total.retries++;
    if(recovery.added)total.expanded++;
    if(!primary.length&&found.length)total.recovered_from_empty++;
    if(recovery.first_changed)total.first_changed++;
   }
   if(!found.length)total.final_empty++;
   if(found[0]?.confidence==='low')total.final_low++;
  },
  snapshot:()=>({...total,weak_language:{...weakLanguage},weak_categories:{...weakCategories}})
 };
}
