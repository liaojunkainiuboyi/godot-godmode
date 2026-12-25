// R4 hints are fixed data. Never infer the caller's permissions or repeat
// game strings, error messages, project paths, or user-supplied metadata.
// Consumers intersect all route references with the current tool snapshot.
export const guidanceEnabled = () => process.env.GP_GUIDANCE !== 'off';

const guides = new Map();
function group(prefix, names, requires, verify) {
 for (const name of names.split(' ')) {
  const route = prefix ? prefix + '.' + name : name;
  if (guides.has(route)) throw Error('Duplicate operation guidance: ' + route);
  guides.set(route, Object.freeze({requires,verify}));
 }
}

// intent on each result already gives the bilingual task. Add only the
// precondition and the observable outcome when requesting its exact schema.
group('', 'doctor', 'Project root', 'Engine, addon and bridge status');
group('', 'script.check', 'Script file and matching engine', 'Parse errors and diagnostics');
group('editor','launch','Installed bridge and project root','Editor readiness and project identity');
group('editor','status logs','Target project','Bridge state or latest errors');
group('editor','quit stop','Confirm ownership and unsaved work','Target session stopped');
group('editor','open_scene','Connected editor and project scene','Active scene path');
group('editor','play','Editor ready and runnable scene','Running state and startup logs');
group('editor','set_auto_tick camera','Live editor','Refresh state or viewport framing');
group('editor','undo redo','Active scene and undo history','Inspect affected nodes again');
group('editor','save_scene','Confirm active scene and write permission','Saved scene path and dirty state');
group('editor','capture compare','Visible editor viewport','Image content or difference threshold');
group('editor','eval','Trusted code in the correct editor','Return value, logs and resulting state');
group('editor','reload_fs','Editor with changed project files','Resource list and import errors');
group('', 'scene.tree resource.list signal.list node.get','Connected editor','Target paths, values and links');
group('node','create delete reparent set_prop','Active editable scene and intended target','Read back affected paths and properties');
group('signal','connect disconnect','Valid emitter and target in active scene','Read back signal connections');
group('runtime','launch','Runnable project and unused instance name','Correct instance ready and startup logs');
group('runtime','instances status','Target project','Expected live instance and process');
group('runtime','stop','Confirm ownership of target instance','Instance removed from live list');
group('runtime','tree get_prop logs','Running target instance','Node paths, values or errors');
group('runtime','set_prop call eval','Trusted operation on live instance','Read back affected values and errors');
group('runtime','reload_script','Live instance and valid script','Reload result and retained state');
group('runtime','pause step step_until timescale','Live instance, pause before stepping','Time state, tick count and stop condition');
group('runtime','input ui_click ui_tree','Live instance and visible target UI for clicks','Resulting controls and game state');
group('runtime','raycast contacts','Active physics world','Hit bodies, layer mask and normals');
group('runtime','watch_signal unwatch_signal events','Live instance and signal watch name','Watch state or emitted events');
group('runtime','perf profile','Live instance under representative load','Frame times, spikes and sample count');
group('runtime','profile_start profile_mark profile_stop profile_status','Same live profiling session','Sampler state, marks and sample count');
group('runtime','snapshot snapshots restore drop_snapshot','Same live instance and snapshot scope','Saved fields, restored values or remaining IDs');
group('runtime','seed record_start record_stop record_status replay','Live instance with reproducible initial state','Recording status, ticks and final game state');
group('runtime','assert wait test','Live instance and explicit conditions','Assertions, failures and timeouts');
group('runtime','capture compare','Rendered game viewport','Image content or difference threshold');
group('lsp','ping build shutdown','Language service for target project','Service status or build diagnostics');
group('lsp','symbols diagnostics definition references hover completion signature','Matching language server and source file','File locations, types or diagnostics');
group('lsp','rename','Confirm symbol and edit scope','Review changed references and diagnostics');
group('debug','probe launch attach disconnect','Target project and debugger endpoint','Session state and target identity');
group('debug','breakpoints output threads pause continue','Active debug session','Breakpoint, output or thread state');
group('debug','stack vars eval step','Stopped debug thread','Frame, location and values after the request');
group('project','catalog','Current connection','Visible scope, intent and argument schema');
group('project','discover extensions engines bridge addons','Project or engine installation','Resolved paths, versions and activation');
group('project','index analyze inspect search impact audit uid history','Readable project files','Matches, dependencies and unresolved references');
group('project','api api_diff docs recipes','Matching engine or reference data','Version and available symbols or recipes');
group('project','import debug_alias','Idle project and writable location','Import errors or alias target');
group('project','batch engine_batch uid_batch migrate recipe mesh_library visual_shader addon recover rollback','Review preview and confirm writes before applying','Inspect resulting files, references and journal');
group('world','support','Live 3D scene and target meshes','Inspect floor gaps and supporting surfaces');
group('world','overlap','Live physics world and target shapes','Separate physical intersections from bounds estimates');
group('world','route route2d','Paused instance and bounded search region','Reachable goals, endpoint distance and path');
group('world','navigation map scan','Running instance and valid world coordinates','Clearance, blocked cells and reachable goals');
group('world','nearby screen observe inspect survey asset','Live instance and target coordinates or nodes','Match paths, transforms and geometry');
group('world','peers','Live multiplayer instance','Peer IDs and authority');
group('world','ui_audit','Live UI tree','Clipping, disabled targets and focus paths');
group('review','memory','Same process for baseline and samples','Growth, orphan counts and retention support');
group('review','functions','Runnable project for a private profiling session','Function costs and sample duration');
group('review','audio materials render','Live scene with relevant media active','Levels, rendering costs or material issues');
group('review','clip views compare','Rendered game and output or reference folder','Frames, views or difference thresholds');
group('review','asset_views shader movie','Engine, input assets and rendering support','Compiler errors or expected frames');
group('review','waveform','Readable PCM WAV','Channel levels and clipping');
group('workshop','state dialogs settings shortcuts','Connected editor','Selection, visible dialogs or current values');
group('workshop','respond plugin invoke','Trusted target, preview where supported','Target identity, result and editor state');
group('workshop','script code','Live editor and intended script buffer','Path, cursor and resulting source');
group('workshop','paint animation batch recipe instance install_asset select','Confirm active editor scene and targets','Inspect selection, node changes and unsaved work');
group('blender','audit compare validate','Readable GLB files','Issues, budget, completeness and pass status');
group('blender','status inspect job','Connected Blender GUI','Target identity and session or job status');
group('blender','export roundtrip send receive','Authorized Blender GUI and asset scope','Artifact, hierarchy, dimensions and validation');
group('build','doctor presets devices','Local export toolchain','Presets, templates, SDK or device availability');
group('build','patch export manifest','Target preset or artifact directory','Output inventory, errors and hashes');
group('build','apk verify preview','Existing exported artifact','Integrity, metadata or preview response');
group('build','deploy','Authorized device and verified APK hash','Package and startup result on that device');
group('qa','trace','Paused instance and observed targets','Per-tick samples and first divergence');
group('qa','compare_trace animation','Reference data and target samples','Pass status and divergent ticks or poses');
group('qa','lockstep','Two to eight paused instances','Tick agreement and first divergence');
group('qa','multiplayer converge','Multiple running instances','Peer agreement, authority and stable samples');
group('qa','session tests repair','Runnable project and authorized test scope','Pass status, failing checks and cleanup');
group('qa','explore replay bug test ui','Target game scenario and evidence scope','Observed game state, failed steps and evidence');

export function operationGuide(route) {
 return guides.get(route);
}

const flows = [
 [/悬空|漂浮|浮空|穿模|穿插|重叠|没挨着地|\b(?:floating|interpenetration|clipping through|overlapping|overlap|clipping furniture)\b/, 'runtime.instances world.survey world.support world.overlap'],
 [/卡顿|掉帧|很卡|卡成|这么卡|那么卡|太卡|一顿一顿|性能瓶颈|帧耗时|\b(?:stutter\w*|laggy|slow game|frame spikes?|low fps|(?:fps|frame) drops?|bottlenecks?)\b/, 'runtime.perf runtime.profile review.memory'],
 [/点不|按不了|遮挡|没反应|无响应|无法点击|\b(?:unclickable|unresponsive|cannot click|not responding|blocked click)\b/, 'runtime.ui_tree world.ui_audit runtime.logs'],
 [/寻路|绕路|过不去|走不通|走不过|绕不过|够不够宽|\b(?:pathfinding|blocked path|unreachable goal|corridor clearance)\b/, 'world.survey world.navigation world.route world.scan'],
 [/内存泄漏|内存.{0,8}(?:上涨|越|增长)|\b(?:memory leak|memory growth|orphan nodes)\b/, 'runtime.instances runtime.perf review.memory'],
 [/没声音|听不见|静音故障|没有声音|\b(?:no sound|silent audio|cannot hear|audio missing)\b/, 'runtime.status review.audio runtime.logs'],
 [/断点|调用栈|调试变量|\b(?:breakpoints?|debug variables|call stack)\b/, 'debug.threads debug.stack debug.vars'],
 [/丢失引用|失效引用|依赖损坏|资源丢失|\b(?:missing assets|broken references|broken dependencies)\b/, 'project.index project.audit project.impact'],
 [/打包失败|导出失败|构建失败|\b(?:build failure|failed export|export failed|cannot export)\b/, 'build.doctor build.presets'],
 [/联机不同步|网络同步|多人同步|\b(?:desync|multiplayer sync)\b/, 'runtime.instances world.peers qa.multiplayer']
].map(([pattern,routes])=>[pattern,routes.split(' ')]);

export function workflowFor(query,found,visible,guard) {
 const text=query.toLowerCase();
 for (const [pattern,steps] of flows) {
  if (!pattern.test(text)) continue;
  // Require corroboration from the visible hits. Do not turn arbitrary
  // names, false friends or unsupported tasks into a plan.
  const hits=found.slice(0,6).map(x=>x.r.route);
  if(steps.includes('world.route')&&hits[0]==='world.route2d'){
   const flat=['runtime.instances','world.route2d'];
   if(flat.every(route=>visible.has(route)&&(!guard||guard(route))))return flat;
   continue;
  }
  // A failed export calls for diagnostics before another build.
  const exportFailure=steps[0]==='build.doctor'&&hits.includes('build.export');
  if (!exportFailure&&!hits.some(route=>steps.includes(route))) continue;
  const plan=steps.filter(route=>visible.has(route)&&(!guard||guard(route)));
  if (plan.length>=2) return plan;
 }
}

const next = {
 'editor.launch':['editor.status','scene.tree'],
 'editor.open_scene':['scene.tree','workshop.state'],
 'editor.save_scene':['editor.status'],
 'runtime.launch':['runtime.status','runtime.tree','runtime.logs'],
 'runtime.reload_script':['runtime.logs','runtime.status'],
 'runtime.record_stop':['runtime.record_status'],
 'runtime.profile_start':['runtime.profile_status'],
 'node.create':['node.get','scene.tree'],
 'node.delete':['scene.tree'],
 'node.reparent':['scene.tree'],
 'node.set_prop':['node.get'],
 'signal.connect':['signal.list'],
 'signal.disconnect':['signal.list'],
 'runtime.set_prop':['runtime.get_prop'],
 'runtime.restore':['runtime.get_prop'],
 'workshop.paint':['workshop.state'],
 'build.export':['build.verify'],
 'blender.export':['blender.validate']
};

function diagnostics(route,code) {
 const runtime=/^(runtime|world|review|qa)\./.test(route);
 const editor=/^(editor|workshop|scene|signal|node|resource)\./.test(route);
 const status=runtime?'runtime.status':editor?'editor.status':'doctor';
 switch (code) {
  case 'BRIDGE_UNREACHABLE': case 'INSTANCE_CHANGED': case 'NOT_CONFIGURED': case 'UNAVAILABLE':
   if(runtime)return [['runtime.instances','runtime.status'],'Confirm the live instance before retrying.'];
   if(editor)return [['editor.status','doctor'],'Check the editor bridge and target project.'];
   return [['doctor'],'Check the service and project.'];
  case 'ENGINE_MISSING': case 'ENGINE_MISMATCH': case 'INCOMPATIBLE':
   return [['doctor','project.engines'],'Check the selected engine and version.'];
  case 'INVALID_ARGUMENT':
   return [['project.catalog'],'Inspect the exact route schema and required fields.'];
  case 'TIMEOUT': case 'BUSY': case 'PARTIAL_EXECUTION': case 'NOT_STOPPED':
   return [[status],'Check current state before repeating any action.'];
  case 'EDIT_CONFLICT': case 'CONFLICT': case 'EXPECTED_HASH':
   return [editor?['workshop.state','scene.tree']:['project.history'],'Refresh state and review changes before retrying.'];
  case 'DAP_ERROR': case 'NO_SESSION':
   return [['debug.probe'],'Check the debugger and session.'];
  case 'LSP_ERROR':
   return [['lsp.ping'],'Check language service and source language.'];
  case 'NO_DEVICE': case 'ADB':
   return [['build.devices'],'Check authorized device identity and connection.'];
  case 'SDK_MISSING': case 'EXPORT_FAILED':
   return [['build.doctor','build.presets'],'Check SDK, templates and preset.'];
  case 'BLENDER_MCP': case 'BLENDER_UNAVAILABLE':
   return [['blender.status'],'Check the target Blender GUI connection.'];
 }
}

// Only annotate known routes and known outcomes. Avoid per-frame status
// overhead, mutation of cached responses, or automatic replay of writes.
export function withGuidance(route,value,visible) {
 if (!guidanceEnabled()||!value||!guides.has(route)||!visible) return value;
 const failed=value.ok===false;
 const hints=failed?diagnostics(route,value.errorCode):null;
 if (failed&&!hints) return value;
 if (!failed&&(!value.ok||!Object.hasOwn(next,route)||value.passed===false||
     value.complete===false||value.applied===false||value.dry_run||value.preview===true)) return value;
 const allowed=typeof visible==='function'?visible:name=>visible.has(name);
 if (!allowed(route)) return value;
 const choices=(failed?hints[0]:next[route]).filter(name=>name!==route&&allowed(name));
 if (failed&&!Object.hasOwn(value,'recovery')) {
  return {...value,recovery:{steps:choices,check:hints[1]}};
 }
 if (!failed&&choices.length&&!Object.hasOwn(value,'recommended_next')) {
  return {...value,recommended_next:choices};
 }
 return value;
}
