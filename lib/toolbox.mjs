import { invalid } from './config.mjs';
import { execute, validate, commands, fields, globalOptions, schema } from './commands.mjs';

import {registerExtensions} from './studio/extensions.mjs';
import {definitions} from './studio.mjs';
export const tools = new Map();
function expose(name,description,commandsByOp,defaultOp) {
  const routes=typeof commandsByOp==='string'?{run:commandsByOp}:commandsByOp;
  const multi=typeof commandsByOp!=='string';
  const options=new Set([...globalOptions,...Object.values(routes).flatMap(fields)]);
  const properties=Object.fromEntries([...options].map(k=>[k,schema(k)]));
  const required=multi?(defaultOp?[]:['op']):commands[routes.run].split(' ').filter(k=>k.startsWith('!')).map(k=>k.slice(1));
  if(multi) properties.op={type:'string',enum:Object.keys(routes),...(defaultOp?{default:defaultOp}:{})};
  if(name==='editor_capture') for (const k of ['pos','rot','look_at']) properties[k]=schema(k);
  if(name.endsWith('_capture'))properties.embed_image={type:'boolean',default:true,description:'Return the resulting PNG inline, up to 4 MiB.'};
  const readOnly = ['doctor','script_check','editor_scene_tree'].includes(name);
  const spec={name:'godot_'+name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint:readOnly,destructiveHint:!readOnly,idempotentHint:readOnly,
      openWorldHint:!readOnly && /eval|launch|input|inspect|mutate|lsp_dap/.test(name)}};
  tools.set(spec.name,{spec,route:args=>routes[args.op??(multi?defaultOp:"run")],run:async (args,menu)=>{
    const {op=multi?defaultOp:'run',...p}=args;
    if(!Object.hasOwn(routes,op)) invalid('Expected op: '+Object.keys(routes).join(', '));
    if(name.endsWith('_capture')) {
      if('embed_image' in p && typeof p.embed_image!=='boolean')invalid('embed_image must be boolean');
      delete p.embed_image;
    }
    if(name==='editor_capture' && (p.pos || p.rot || p.look_at)) {
      const opts=Object.fromEntries(Object.entries(p).filter(([k])=>globalOptions.includes(k)||['pos','rot','look_at'].includes(k)));
      if(p.idempotency_key)invalid('Set the editor camera in a separate request before using a capture key');
      if(op!=='capture'||p.view==='2d')invalid('Camera parameters only apply to 3D editor capture');
      delete p.pos; delete p.rot; delete p.look_at;
      validate('editor.capture',p);
      await execute('editor.camera',{...opts,action:'set'});
    }
    return execute(routes[op],p,menu);
  }});
}
const group=(prefix,ops)=>Object.fromEntries(ops.split(' ').map(k=>[k,prefix+'.'+k]));
expose('doctor','Check Godot 4.4–4.8, project, addon and bridge discovery. Pass project_path explicitly.','doctor');
expose('script_check','Parse a GDScript file headlessly and report line diagnostics.','script.check');
expose('editor_launch_or_status','Launch, inspect, open_scene, refresh files, play, stop, camera or quit. Launches writable by default. Use wait=true and read_only=true for protected inspection.',group('editor','launch status open_scene set_auto_tick reload_fs play stop logs camera quit'),'status');
expose('editor_scene_tree','Inspect the edited scene hierarchy including optional transforms.','scene.tree');
expose('editor_mutate_node','Create, delete, reparent, set_prop, undo, redo or explicitly save. Use parent "." for the scene root.',
  {...group('node','get create delete reparent set_prop'),signal_list:'signal.list',signal_connect:'signal.connect',signal_disconnect:'signal.disconnect',resources:'resource.list',...group('editor','undo redo'),save:'editor.save_scene'});
expose('editor_capture','Capture a 3D or 2D viewport. Optional pos and look_at/rot set the 3D camera first.',group('editor','capture compare'),'capture');
expose('editor_eval','Run trusted multiline GDScript (code or file) with editor, scene and ctx.','editor.eval');
expose('runtime_launch','Launch the project with an ephemeral runtime bridge. Pass instance to run multiple concurrent clients (e.g. "p1", "p2"). Use wait=true for automation.','runtime.launch');
expose('runtime_stop','Quit one controlled game (optional instance) or all active runtime instances (all=true) and wait for exit.','runtime.stop');
expose('runtime_inspect','Inspect the game, list active runtime instances, raycast from/to 2D or 3D points (optional path excludes a body), get CharacterBody contacts, read/write a property, call a method, hot-reload GDScript, assert/wait on a condition, take & restore named snapshots (targets: [{path,props}]), run test steps, profile frames and hitches (watch, hitch_ms, report_path), inspect logs. Pass optional instance for multi-instance.',
  group('runtime','status instances tree raycast contacts get_prop set_prop call reload_script watch_signal unwatch_signal events perf profile profile_start profile_status profile_mark profile_stop logs snapshot restore snapshots drop_snapshot wait assert test'),'status');
expose('runtime_input','Use action + press/release/hold, key + press/release/tap, mouse + x/y or sequence with wait_ms. Use record_start, record_stop (optional tape_path) and replay for physics-tick input.',group('runtime','input record_start record_stop record_status replay'),'input');
expose('runtime_ui','Find visible Controls or click one unique path, name or text substring. Supports optional instance.',group('runtime','ui_tree ui_click'),'ui_tree');
expose('runtime_time','Pause with enabled, step or step_until condition with frames and kind (physics or process), seed the global RNG, or set timescale.',group('runtime','pause step step_until timescale seed'));
expose('runtime_capture','Save a PNG from current camera, camera path, or temporary pos + look_at. op=compare compares actual against reference with tolerance, max_diff_ratio, optional diff_path.',group('runtime','capture compare'),'capture');
expose('runtime_eval','Run trusted GDScript code or file, including await wait_frames(n), inside the running game. Supports optional instance.','runtime.eval');
expose('lsp_dap','language=csharp uses OmniSharp and NetCoreDbg (build, launch, attach, pause, threads, disconnect, shutdown). LSP navigation: file, zero-based line & character. Rename returns edits, pass apply=true to write with backup. DAP breakpoints use 1-based lines; probe, stack, vars, eval, step, continue.',
  {...group('lsp','ping symbols diagnostics definition references rename hover completion signature build shutdown'),...group('debug','probe breakpoints continue step stack vars eval launch attach disconnect pause threads output')});


for(const definition of definitions)expose(...definition);
registerExtensions(tools,execute);
