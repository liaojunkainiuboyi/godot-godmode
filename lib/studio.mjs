// Composite tools have a small advertised schema. Each op documents its own
// options in this catalog, also available offline through project.catalog.
import path from 'node:path';
import fs from 'node:fs';
import {invalid,fault,atomic,local,endpoint} from './config.mjs';
import {rpc} from './bridge-client.mjs';
import {checkCancelled} from './requests.mjs';

export const groups={
 project:{
  summary:'Project dependencies, UIDs, symbol references, scene and resource analysis. Journaled file and scene transactions, addon lifecycle and recovery.',
  catalog:'group? List visible composite contracts (* required). Or search with query? (Chinese, English or exact route), schema?, limit? (1..32), offset?, directory? (grouped bilingual index) and stats? (anonymous counts). Weak searches retry automatically. Empty query lists all visible names.',
  extensions:'Discover ## @mcp_tool typed static functions under res://mcp_tools. Returns signatures and SHA-256 without running project code.',
  bridge:'action? status|install|remove, apply?, with_runtime_autoload?, expected? Inspect or update this editor addon and activation. Preview by default.',
  import:'read_only?, embedded_glb? Run an editor import on an idle project. embedded_glb enables the Godot 4.4 minimized OpenGL compatibility path where supported. Requires writable copy.',
  debug_alias:'action? open|close, alias? use project_path returned by open, apply? Temporary ASCII directory alias for legacy Windows DAP, shares project data. Stop first.',
  engines:'folders? absolute search folders, hashes? Find installed Godot executables without launching any. Optional SHA-256 pinning via GP_GODOT_SHA256 and GP_GODOT_GUI_SHA256.',
  discover:'dir? absolute root (default project_path), depth?, limit?, version? Find projects and main scenes, skipping links and dependency folders.',
  analyze:'limit?, prefix?, query?, engine_dependencies? Reachable files, orphan candidates, cyclic dependencies, signal flow, script metrics, nodes and exports. Optional native pass reads imported dependencies in a copy.',
  migrate:'dir*, apply?, expected?, check_limit? Godot 3 to 4 preview. apply=true converts a private copy, checks import and scripts, reports changed files and migration warnings. Source always untouched.',
  docs:'class?, member?, query?, kind?, inherit?, limit?, refresh? Search API text, signatures, property accessors and class lineage from the selected local engine.',
  api_diff:'before* absolute Godot 4 extension API dump JSON, class?, kind?, query?, limit? Compare signatures with the current engine. Obtain the baseline cache path with project.api.',
  api:'class?, query?, limit?, inherit? ClassDB methods, properties, constants, signals, enums and ancestry from the selected engine.',
  recipes:'kind? List available scene and resource recipes and parameters.',
  recipe:'name*, path*, params?, apply?, expected? Build a scene or resource in real Godot and commit it atomically.',
  mesh_library:'path* new or existing .tres, items? [{file,node?,id?,name,merge?,collision? none|convex|trimesh,replace?}], expected?, apply? Omit items to inspect. Build and reload a GridMap MeshLibrary from static scene nodes or imported meshes.',
  visual_shader:'path* .tres, mode? spatial|canvas_item|particles|sky|fog, steps? visual_node|visual_link|visual_unlink|visual_group|visual_set|visual_move|visual_remove, apply?, expected? Inspect or edit a VisualShader graph and reload all stages.',
  engine_batch:'scenes* [{path,expected?,steps:[...]}], apply? Godot reload and shared journal. res://project.godot accepts input_action (name, mode merge|replace|remove|delete, events, deadzone?) for keycode/physical_keycode/mouse_button/joy_button/joy_axis.',
  uid_batch:'changes* [{uid,new_uid}], apply? Checked simultaneous UID migrations, preview by default.',
  index:'include_files?, limit?, prefix?, engine_dependencies? Index static resources, scenes, GLBs, signals, scripts and UIDs. report_path writes full graph.',
  impact:'path* (res://file), depth?, limit?, engine_dependencies? Incoming and outgoing transitive references.',
  search:'query*, prefix?, limit?, definitions_only? UTF-8 text references and symbol declarations.',
  inspect:'path*, query?, limit? Scene nodes, materials, scripts, signals, or embedded GLB metadata. For .tscn use expand_instances=true with offset? to traverse project-local nested scenes in one read. Reports origins, cycles and opaque instances. No editor or script execution. For .tscn select? requests fields, where, any, order_by or group_by and returns paged rows with a snapshot. Do not combine select with query.',
  audit:'limit?, engine_dependencies? Broken references, duplicate IDs, bad resource pairs and shader includes.',
  uid:'path? or uid? Inspect ID mapping. With path and new_uid, preview or apply a checked UID migration.',
  batch:'edits* array of {path,op:write|replace|delete|move|set_node|set_resource|set_setting,expected?,...}, apply?, label? Preview by default. Existing files require expected SHA-256 for apply.',
  history:'limit? Show journals and pending recovery.',
  recover:'id?, apply? Inspect or reconcile interrupted journals. Preserves unknown external changes.',
  rollback:'id*, apply? Preview or restore a committed transaction after drift checks.',
  addons:'List plugins and enabled state.',
  addon:'action* install|update|enable|disable|remove, name*, source? local directory, apply?, expected? manifest digest for removal or update. prune? remove files missing in an update (default false).'
 },
 world:{
  summary:'Live 3D navigation, reachability, collision and support audits. Uses the running physics world.',
  nearby:'origin* [x,y] or [x,y,z], path?, radius?, group?, class?, query?, only_visible?, limit? Return nearby scene nodes in distance order.',
  screen:'view* 2d|3d, targets? node paths, point? viewport [x,y], camera? 3D, path?, mask?, areas?, exclude?, length? Project to the viewport and physics-pick at a viewport point.',
  route2d:'from*, to* [x,y], bounds* [x,y,width,height], step?, radius?, margin?, mask?, exclude?, areas?, path? In a paused 2D game, check a swept disk and find tested AStar2D detours.',
  ui_audit:'root?, min_target? (24), include_hidden?, limit? Inspect control roles, clipped bounds, labels, focus navigation, disabled or undersized targets. No simulated input.',
  peers:'path? Read local MultiplayerAPI, transport, known peer IDs, authority and direct ENet statistics. No network addresses returned.',
  observe:'targets* [{path,props}], since? previous revision, remember? Read 1..128 scalar or vector fields at one engine boundary. Returns typed columns, live values or changes.',
  navigation:'from*, to*, layers?, snap?, tolerance?, radius?, height?, exclude?, ground?, stride?, max_step?, floor_drop? Test path endpoints and check the route against bodies.',
  inspect:'path?, query?, limit? Inspect tile layers, painted cells, animation clips, tracks and keys, navigation polygons, groups and signals. Alternatively select? queries one runtime tree, root? or source_scene? .tscn, max_depth?, offset?, limit?, expected_snapshot?. Narrow with where, group_by and order_by. Source links match paths.',
  map:'origin?, goals? [{name,pos}], layers?, snap?, radius?, height?, exclude?, ground?, stride?, max_step?, floor_drop?, limit? Regions, connected paths and blocked goals.',
  route:'origin*, size* [width,depth], goals* [{name,pos}], step?, snap?, grid_snap?, radius?, height?, exclude? Compare grounded navigation and swept grid detours in a paused runtime. Returns proposed waypoints and end distances.',
  scan:'origin*, size* [width,depth], step?, radius?, height?, exclude?, floor_drop?, max_step?, mask?, targets? Capsule clearance, swept edges, reachable cells and blocked goals.',
  overlap:'path?, query?, mask?, limit?, min_depth?, max_shapes?, edge_budget?, triangle_budget? True physics shape intersections and estimated visual bounds.',
  support:'path?, query?, mask?, limit?, clearance?, up?, exclude? Visible mesh support and floor gap candidates.',
  survey:'query?, path?, limit? World transforms, AABBs, doors, interactables, bodies, collision shapes and navigation.',
  asset:'path*, expected_size?, tolerance?, probe?, camera_check?, require_camera_candidate? In-game geometry, materials and collision. Optional visibility hierarchy, camera layers, frustum planes, cull mode and sampled winding.'
 },
 review:{
  summary:'Rendering diagnostics, shader compiler, runtime GPU & CPU timings, script profiler, camera suites and visual regression.',
  asset_views:'file* standalone GLB, reference? GLB, or pairs* [{name,file,reference?}], dir*, size_px? 128..1536, renderer?, views? [{name,direction,focus?,scale?}], tolerance? 0..255, max_diff_ratio? 0..1. Render in a private Godot scene with fixed cameras and lighting. Compare foreground pixels and reject blank views.',
  shader:'file* (res:// shader) Compile on a real renderer in an isolated test process.',
  materials:'query?, path?, limit? Inspect real meshes, lights, texture slots, shader status, transparencies and material overrides.',
  memory:'baseline? snapshot object or absolute JSON, samples? 1..60, interval_ms?, limit?, detail?, max_growth? {nodes,orphans,static_bytes,...}, max_retained? Inspect process growth, orphan IDs when supported, peak counters and post-baseline retention.',
  audio:'limit?, sample_ms? (0..5000), include_stopped? Inspect buses, effects, routes, player states, potential mute paths and measured levels.',
  movie:'dir*, scene?, frames?, fps?, size? [w,h], encode? Use Godot Movie Maker in its own process. Validate PNGs and synchronized WAV. Optional MP4 via configured GP_FFMPEG.',
  waveform:'file* absolute WAV path, windows? (1..512). Inspect PCM peaks, clipping, signal and per-channel RMS. No decoding services.',
  clip:'dir*, ticks? or tape? v1 input, fps?, max_resolution?, quality?, lockstep? (default true) Capture real rendered ticks to a silent seekable WebM, individual frames and timing manifest.',
  render:'frames?, settle?, hide_paths?, overdraw?, dir?, max_resolution? Real CPU/GPU timings and optional hide-and-restore. overdraw=true saves reference and additive viewport PNGs to a folder outside the game.',
  functions:'scene?, duration_ms?, limit?, native?, headless?, max_fps? Launch owned game, collect native Godot debugger function profiles and stop.',
  views:'targets? [{name,pos,look_at,fov?}], path?, query?, count?, distance?, dir*, reference_dir?, tolerance?, max_diff_ratio?, max_resolution?, settle_frames? Auto cameras when targets omitted.',
  compare:'dir*, reference_dir*, tolerance?, max_diff_ratio?, ignore_rects? Compare existing named PNG sets through the live engine.'
 },
 workshop:{
  summary:'Guarded live editor batches with Undo/Redo, UI and dialog management, project addon controls, selections, shortcuts and settings.',
  state:'Inspect open scenes, selection, display and plugins. activity_limit? 0..512 for recent sanitized operation names, timing and results. Alternatively select? queries the edited scene, with source_scene? .tscn, max_depth?, offset?, limit? and expected_snapshot?.',
  paint:'path* TileMapLayer, cells* [{pos:[x,y],source,atlas:[x,y],alternative?,erase?}], apply? Validate cells on a copy and commit as one undo group.',
  animation:'path* AnimationPlayer, name*, length?, loop?, library?, tracks* [{path,keys:[{time,value,transition?}],discrete?}], replace?, apply? Build a checked, undoable animation.',
  batch:'steps* [{op:create|delete|set|scatter|layout,...}], apply? One undo group. scatter: file,parent?,prefix?,count,seed,origin,size,spacing?,turn?,exclude?. layout: path,anchors?,offsets?,colors?,font_sizes?,styles?.',
  dialogs:'List visible dialogs and instance IDs.',
  respond:'id*, action* cancel|confirm, apply* Rechecks visible dialog identity.',
  settings:'query?, limit?, key?, value?, apply? Inspect and edit a non-sensitive setting.',
  shortcuts:'query?, limit?, key?, events?, apply? Read or replace keyboard shortcut events.',
  plugin:'name*, action* reload|enable|disable, apply? Editor plugin lifecycle.',
  select:'paths* relative scene paths, focus? Set actual editor selection.',
  invoke:'name*, input?, expected?, apply? Validate or invoke a trusted project extension in the editor. Read the hash from project.extensions.',
  script:'path*, line? Open resource at a source location.',
  code:'path?, action? state|insert|replace_selection, text?, expected?, line?, column?, selection_hash?, apply? Read tabs, cursor and selected text. Edit the current buffer as one undoable change, without forcing save.',
  recipe:'name*, params?, parent?, node_name?, pos?, apply? Insert a new recipe hierarchy as one editor Undo action.',
  instance:'file*, parent?, node_name?, pos?, apply? Add a linked PackedScene child with Undo.',
  install_asset:'file* imported PackedScene, node_name*, parent?, pos?, rot?, scale?, collision? box|convex|trimesh|none, lod?, script?, material?, replace?, apply? Creates undoable hierarchy. Does not save.'
 },
 blender:{
  summary:'Authenticated Blender MCP live GUI only. Round-trip scene collections and GLBs with real editor import, reversible placement, inspection, validation and evidence.',
  status:'port? (default 9876) Inspect active guarded Blender via its MCP.',
  inspect:'port?, names?, collection? Inspect live objects, units, modifiers, shape keys and dimensions.',
  export:'port?, names? or collection?, dir*, label?, animations?, preview?, blend_copy? Export selected hierarchy without changing the user file.',
  roundtrip:'port?, file* standalone GLB, dir*, label?, preview?, blend_copy?, edits? {material,base_color,roughness,metallic}, animations?, tangents?, budget?, hierarchy? report|paths|ordered. Import into private scene, optionally edit PBR and re-export. Or use reconcile? {sha256*,image_names?,node_order?,shading?,split?:{mesh or mesh_index,primitive},light_requirement?} for a pinned no-edit export with fixed ordered checks, poses and 6 Godot views.',
  audit:'folder? res:// subtree or files? GLB paths, limit?, budget? Check embedded image dimensions, UV, tangents, skins, animation and morph names. report_path saves every mesh.',
  compare:'reference*, file* GLB, budget? Optional hierarchy=report|paths|ordered on single or batch reads checks glTF node paths, roles and sibling order. Detect structure, PBR, target, clip, bone and image changes. Batch form: pairs* [{name,reference,file,reference_sha256?,sha256?}], dir* outside project, budget?, reject_changes?, pose_check? (all clips), appearance_checks? [{renderer,size_px,tolerance,max_diff_ratio,views}], limit?. Check 1..100 pairs. Complete and passed are separate. No writes to inputs.',
  validate:'file*, budget?, expected_size?, tolerance? Offline GLB validation of resources, accessors, meshes and morphs.',
  send:'port?, names? or file? or collection?, dir*, target* res://.glb, node_name*, pos?, collision?, lod?, material?, script?, apply?, expected?, preview?, edits?, preserve_source? for an unedited, byte-exact import after live inspection, budget?, hierarchy? report|paths|ordered for a GLB, appearance_check? {size_px,renderer,views,tolerance,max_diff_ratio} for static GLB previews, pose_check? {clip,samples,tolerance,strict_paths} for animated res:// GLB, save?, replace?, scene? map_anisotropy? true installs a checked post-import script for KHR_materials_anisotropy. Live export, placement and validation.',
  receive:'path* scene node in editor, dir*, port?, label?, keep?, evaluated?, allow_loss? Export node GLB to private live Blender scene.',
  job:'port?, id* Inspect an earlier Blender job without resubmitting.'
 },
 build:{
  summary:'Isolated Windows/Linux/Android/Web export, Android devices and explicit deployment, release integrity and package manifests.',
  doctor:'Check SDKs, templates, host, presets and destinations.',
  presets:'Read Godot preset names, platforms and feature flags, omitting credentials.',
  patch:'dir*, patches* previous PCK paths, name?, preset? Export an incremental PCK with the selected Godot binary.',
  export:'platforms* array windows|linux|android|web|pck, dir*, threads? (Web), debug?, name?, preset?, smoke?, package_id?, architectures?, keep_stage? Export in a private project copy.',
  preview:'action? probe|start|status|stop, file? exported Web HTML, ttl_seconds? Localhost preview on the current MCP process. Verify MIME, isolation headers and bytes. Expires automatically.',
  apk:'file* APK, expected?, package_id? Verify a signed Android artifact locally and inspect its certificate, SDK and ABIs.',
  devices:'List connected adb devices, no installation.',
  deploy:'file* APK, serial*, expected* SHA-256, package_id?, apply?, replace?, launch? Check ABI and API, select one authorized device, install and verify app startup.',
  manifest:'dir*, name? Hash artifact tree and produce CycloneDX metadata.',
  verify:'dir*, file* JSON manifest. Verify contents and inventory.'
 },
 qa:{
  summary:'Autonomous bounded input-driven playtesting, visual checks, reproducible findings, route replay and verified reversible repairs.',
  animation:'file* GLB, reference? GLB, clip?, samples? 2..601, tolerance?, time_tolerance?, require_motion?, imported?, strict_paths? Sample real Godot mesh, bone and blend shape poses at matching clip phases. report_path retains every sample.',
  trace:'targets* [{path,props}], frames? 1..3600 or tape? object/absolute JSON, reseed?, reference? trace or absolute JSON, tolerance?, samples? Pause first. Sample the initial state and every physics tick. report_path stores full rows.',
  compare_trace:'reference*, actual* trace objects or absolute JSON paths, tolerance? Compare typed samples and locate the first divergent tick. No live game needed.',
  lockstep:'instances* 2..8 paused runtimes, targets* [{path,props}], frames? or tape?, reseed?, samples?, tolerance? Step peers concurrently. Compare every observed physics tick against the first peer.',
  ui:'steps* [{op, target, ...}]. Select by path or exact {name,text,class,label}. Use focus, key, type, click, drag or expect with is and wait_ms. Returns passed, stop index and control evidence.',
  multiplayer:'instances* [host, client, ...], path?, topology? full|star, authority? instance, targets? [{path,props}], tolerance?, stable?, wait_ms?, interval_ms? Check live peer graph, authority and replicated properties in 2..8 processes.',
  session:'players* [{instance,user_args,scene?,seed?,max_fps?,language?}] server first. Launch a disposable headless network game and verify as multiplayer. stop all owned processes on success, failure or cancellation.',
  converge:'instances* 2..8 runtimes, targets* [{path,props}], tolerance?, stable?, wait_ms?, interval_ms? Observe peer agreement for consecutive samples without editing the world.',
  tests:'action? list|run|create, framework? native|gut|gdunit4, file?, folder? res://tests, scene?, dir? (required for run), name?, apply?, keep_stage? Discover suites, scaffold tests, or run them in a disposable copy.',
  explore:'player*, goals? [{name,pos,interact?}], camera?, max_steps?, stride?, tolerance?, controls?, dir*, seed?, use_nav?, discover?, count?, mouse_radians?, interact?, allow_existing? Uses live actions, never writes player positions.',
  replay:'file* exploration report, dir*, tolerance?, fresh?, max_fps? Repeat input and check waypoints and state.',
  bug:'dir*, title*, player?, goal?, context_view?, steps?, paths?, details?, include_tree? Capture live evidence, collision, logs, source links and JSON/Markdown.',
  test:'file* or steps*, dir*, title?, player?, goal?, context_view? Execute scenario and capture automatic failure report.',
  repair:'dir*, recipe* (set_node|disable_collision|enable_collision|replace_text|correct_transform|replace_asset), verify* fresh runtime tests, apply?, expected?, allow_original? Test baseline, fix and regression in private copy; promote only after proof.'
 }
};
const runtimeGroup=g=>['world','review','qa'].includes(g);
export const studioCommands=Object.fromEntries(Object.entries(groups).flatMap(([g,ops])=>Object.keys(ops)
  .filter(n=>n!=='summary').map(n=>[g+'.'+n,'options report_path'+(runtimeGroup(g)?' instance':'')])));
export const definitions=Object.entries(groups).map(([group,{summary,...ops}])=>{
  const help=group==='project'
    ? 'Find operations via op=catalog with options={query:"task or route"}. Weak searches auto-retry and include a bilingual directory. Use schema:true on an exact route.'
    : 'godot_project op=catalog describes all operations.';
  const routes=Object.fromEntries(Object.keys(ops).map(op=>[op,group+'.'+op]));
  return [group,summary+' Pass fields inside options. '+help,routes];
});

// Keep the descriptions in both discovery views consistent with authorize().
// These five readable operations have additional options only in full mode.
const restrictedDescriptions={
  'project.analyze':'limit?, prefix?, query? Analyze reachable files, orphans, dependencies, scripts and scenes offline.',
  'project.index':'include_files?, limit?, prefix? Index static resources, scenes, GLBs, signals, scripts and UIDs.',
  'project.impact':'path* (res://file), depth?, limit? Trace incoming and outgoing references offline.',
  'project.audit':'limit? Inspect broken references, duplicate IDs, bad resource pairs and shader includes.',
  'workshop.shortcuts':'query?, limit?, key? Read editor keyboard shortcut bindings.'
};
export function contractDescription(profile,group,verb){
  if(!Object.hasOwn(groups,group)||!Object.hasOwn(groups[group],verb))return undefined;
  const full=groups[group][verb];
  return profile==='full'?full:restrictedDescriptions[group+'.'+verb]??full;
}

// The group view and keyword search must agree, including after a toolset change.
// In a restricted profile the original summary can describe unavailable writes.
function visibleGroups(profile,specs){
  const result={};
  for(const spec of specs){
    const name=spec.name.slice('godot_'.length);
    if(!Object.hasOwn(groups,name))continue;
    const {summary,...ops}=groups[name];
    const allowed=spec.inputSchema.properties.op.enum;
    const selected=Object.keys(ops).filter(op=>allowed.includes(op));
    if(!selected.length)continue;
    result[name]={summary:selected.length===Object.keys(ops).length?summary:spec.description,
      ...Object.fromEntries(selected.map(op=>[op,contractDescription(profile,name,op)]))};
  }
  return result;
}
export async function studio(cmd,p,execute,menu){
  const [g,op]=cmd.split('.');
  const o=p.options??{};
  if(p.idempotency_key)invalid('Composite tools do not accept idempotency keys. Inspect their receipt before retrying.');
  if(typeof o!=='object'||!o||Array.isArray(o))invalid('options must be a JSON object');
  if(o.apply!==undefined&&typeof o.apply!=='boolean')invalid('apply must be boolean');
  if(o.limit!==undefined&&(!Number.isSafeInteger(o.limit)||o.limit<1||o.limit>10000))invalid('limit must be 1..10000');
  if(o.dir!==undefined&&(typeof o.dir!=='string'||!path.isAbsolute(o.dir)))invalid('dir must be absolute');
  if(p.report_path&&!/\.json$/i.test(p.report_path))invalid('report_path must end in .json');
  if(p.report_path&&fs.existsSync(p.report_path)&&!fs.lstatSync(p.report_path).isFile())invalid('Invalid report_path');
  if(p.report_path){
    const dest=path.resolve(p.report_path);
    let dir=path.dirname(dest);
    while(!fs.existsSync(dir)&&path.dirname(dir)!==dir)dir=path.dirname(dir);
    const resolved=path.join(fs.realpathSync(dir),path.relative(dir,dest));
    const {under}=await import('./studio/util.mjs');
    if((under(p.project_path,dest)||under(fs.existsSync(p.project_path)?fs.realpathSync(p.project_path):p.project_path,resolved))&&
       !under(path.join(p.project_path,'.godot','godot_pipeline_reports'),resolved))invalid('Use a report folder outside the project, or .godot/godot_pipeline_reports');
  }
  const base={project_path:p.project_path,timeout:p.timeout,...(p.godot?{godot:p.godot}:{})};
  const call=(method,body={})=>execute(method,{...base,...(/^(runtime|world|qa|review)\./.test(method)&&p.instance?{instance:p.instance}:{}),...body});
  const live=(role,method,body)=>rpc(p,role,method,{options:body});
  const ctx={o,p,op,call,live,execute,base};
  checkCancelled();
  let result;
  const tables={'project.inspect':'project','world.inspect':'runtime','workshop.state':'editor'};
  if(Object.hasOwn(tables,cmd)&&Object.hasOwn(o,'select')){
    const {queryNodes}=await import('./studio/node-query.mjs');
    result=await queryNodes(ctx,tables[cmd]);
  }
  else if(cmd==='project.catalog'){
    const profile=menu?.profile??'full';
    // The stdio host already provides the current (possibly dynamic) view.
    // Other callers with an explicit toolset must use the same initial filter.
    let specs=menu?.specs;
    if(!specs&&process.env.GP_TOOLSETS){
      const {inventory}=await import('./access.mjs');
      const {toolsets}=await import('./toolsets.mjs');
      specs=toolsets(inventory(profile),process.env.GP_TOOLSETS).list();
    }
    if(!['query','schema','limit','offset','directory','stats'].some(k=>Object.hasOwn(o,k))){
      const visible=specs??(await import('./access.mjs')).inventory(profile);
      const listed=visibleGroups(profile,visible);
      if(Object.keys(o).some(k=>k!=='group'))invalid('Expected group or query, schema, limit, offset, directory, stats');
      if(Object.hasOwn(o,'group')&&(typeof o.group!=='string'||!Object.hasOwn(listed,o.group)))invalid('Unknown group');
      if(o.group)return {version:'3.1.0',options:listed[o.group]};
      // Legacy menus only cover composite tools. Include the rest of the
      // authorized inventory even when a client doesn't know to pass query.
      const {compact}=await import('./discovery.mjs');
      const {search_revision,available,scope,directory}=compact(profile,visible).find({limit:1});
      return {version:'3.1.0',search_revision,profile,available,scope,directory,options:listed};
    }
    if('group'in o)invalid('Use group by itself, or use search options without group');
    const {compact}=await import('./discovery.mjs');
    result={version:'3.1.0',...compact(profile,specs).find(o,menu?.metrics)};
  }
  else if(cmd==='workshop.invoke')result=await (await import('./studio/extensions.mjs')).invoke(p,o,execute);
  else if(g==='workshop'){
    if(op==='recipe'){
      const {recipes,validateParams}=await import('./studio/engine-edits.mjs');
      const r=recipes.find(r=>r.name===o.name&&r.kind==='scene');
      if(!r)invalid('Choose a scene recipe');
      validateParams(p,r,o.params??{});
    }
    if(op==='instance'||op==='recipe'){
      if(o.node_name!==undefined&&typeof o.node_name!=='string')invalid('Expected node name');
      if(o.pos!==undefined)(await import('./studio/util.mjs')).vec(o.pos,o.pos?.length===2?2:3);
    }
    result=await live('editor',cmd,o);
  }
  else {
    const module=await import('./studio/'+g+'.mjs');
    result=await module.run(ctx);
  }
  if(p.report_path){
    const file=path.resolve(p.report_path);
    atomic(file,JSON.stringify(result.full_report??result,null,2)+'\n');
    result.report_path=file;
  }
  delete result.full_report;
  return result;
}
