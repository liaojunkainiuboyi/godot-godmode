// Never opens the user's game. The fixture has its own process counters and event listeners.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {execute, errorResult} from '../lib/commands.mjs';
import {alive, endpoint, local, projectFile, read, state} from '../lib/config.mjs';

const out = path.join(import.meta.dirname, 'out');
fs.mkdirSync(out, {recursive: true});
const scratch = fs.mkdtempSync(path.join(out, 'runtime-fixture-'));
const p = {project_path: scratch, timeout: 60000};
const run = (cmd, params = {}) => execute(cmd, {...p, ...params});
const evaluate = async code => (await run('runtime.eval', {code})).value;
const report = {ok: false, checks: [], sessions: []};
const scene = 'res://fixture.tscn';
const node = '/root/Fixture';
let pid;

async function session(fallback) {
  const start = await run('runtime.launch', {wait: true});
  assert(!start.reused);
  pid = start.pid;
  assert(start.ready && start.scene === scene && endpoint(p, 'runtime')?.pid === pid);
  assert.equal(path.basename(start.launcher), fallback ? 'runtime_bootstrap.gd' : 'runtime_launcher.tscn');
  const count = await evaluate('return tree.get_node_count_in_group("_godot_pipeline_runtime")');
  assert.equal(count, 1);
  report.sessions.push({pid, launcher: path.basename(start.launcher), bridges: count});
}

async function shutdown() {
  const end = await run('runtime.stop', {timeout: 12000});
  assert(end.pid === pid && end.stopped && !end.forced && !alive(pid));
  assert(!fs.existsSync(state(p, 'runtime')));
  report.sessions.at(-1).stopped = true;
  pid = undefined;
}

try {
  fs.writeFileSync(projectFile(p), `config_version=5

[application]
config/name="Godot Pipeline Runtime Fixture"
config/description="独立测试 • 输入与步进"
config/features=PackedStringArray("4.8", "GL Compatibility")
run/main_scene="res://fixture.tscn"

[display]
window/size/viewport_width=480
window/size/viewport_height=270

[rendering]
renderer/rendering_method="gl_compatibility"
`);
  fs.writeFileSync(local(p, scene), `[gd_scene format=3]
[ext_resource type="Script" path="res://fixture.gd" id="1"]
[node name="Fixture" type="Node3D"]
script = ExtResource("1")
[node name="Play" type="Button" parent="."]
offset_right = 160.0
offset_bottom = 60.0
text = "点击开始"
[node name="Zone" type="Control" parent="."]
offset_left = 180.0
offset_right = 320.0
offset_bottom = 60.0
`);
  fs.writeFileSync(local(p, 'fixture.gd'), `extends Node3D
var frames := 0
var clicks := 0
var polled := 0
var callbacks := 0
var keys := 0
var buttons := 0

func _ready():
    InputMap.add_action("gp_move")
    $Play.pressed.connect(func(): clicks += 1)

func _process(_dt):
    frames += 1
    if Input.is_action_pressed("gp_move"):
        polled += 1

func _input(event):
    if event.is_action_pressed("gp_move"):
        callbacks += 1
    if event is InputEventKey and event.pressed and event.keycode == KEY_W:
        keys += 1
    if event is InputEventMouseButton and event.pressed:
        buttons += 1
`);
  const imported = await run('script.import');
  assert.equal(imported.exit, 0);
  assert.deepEqual(imported.diagnostics, []);
  report.checks.push('script.import');
  const original = read(projectFile(p));
  assert(original.includes('独立测试'));
  assert(!fs.existsSync(local(p, 'addons')));
  await session(true);
  const auth = await fetch('http://127.0.0.1:'+endpoint(p, 'runtime').port+'/rpc', {
    method: 'POST', body: '{}', signal: AbortSignal.timeout(5000)
  });
  assert.equal(auth.status, 401);
  await auth.text();
  report.checks.push('no-addon bootstrap', 'unauthenticated HTTP 401');

  const ui = await run('runtime.ui_tree', {only_visible: true});
  assert.equal(ui.count, 2);
  assert.equal(await evaluate('return scene.clicks'), 0);
  for (const selector of [{text: '开始'}, {name: 'Play'}, {path: node+'/Play'}]) {
    assert.equal((await run('runtime.ui_click', selector)).clicked, node+'/Play');
  }
  report.clicks = await evaluate('return scene.clicks');
  assert.equal(report.clicks, 3);
  assert.equal((await run('runtime.ui_click', {name: 'Zone'})).via, 'Viewport.push_input');
  report.checks.push('semantic button by text/name/path', 'Control.gui_input');

  const sequence = [
    {action: 'gp_move', mode: 'hold', duration_ms: 300}, {wait_ms: 30},
    {key: 'W', mode: 'tap', duration_ms: 80}, {mouse: 'move', x: 410, y: 160},
    {mouse: 'click', x: 410, y: 160}, {mouse: 'wheel', x: 410, y: 160, direction: 'down'}
  ];
  const before = await evaluate('return scene.buttons');
  assert.equal((await run('runtime.input', {sequence})).completed, sequence.length);
  report.input = await evaluate('return {"polled":scene.polled, "callbacks":scene.callbacks, "keys":scene.keys, "buttons":scene.buttons, "held":Input.is_action_pressed("gp_move")}');
  const {polled, callbacks, keys, buttons, held} = report.input;
  assert(polled > 0 && callbacks === 1 && keys >= 1 && buttons - before >= 2 && !held);
  report.checks.push('action polling + callbacks', 'wait + key + mouse sequence');

  const prop = {path: node, prop: 'position'};
  const value = {type: 'Vector3', args: [2, 3, 5]};
  await run('runtime.set_prop', {...prop, value});
  assert.deepEqual((await run('runtime.get_prop', prop)).value, value);
  assert.deepEqual((await run('runtime.call', {path: node, method: 'get_position'})).value, value);
  assert.equal((await run('runtime.timescale', {scale: 0.5})).timescale, 0.5);
  report.checks.push('set/get/call Vector3', 'timescale');

  await run('runtime.pause', {enabled: true});
  const frameBefore = await evaluate('return scene.frames');
  const step = await run('runtime.step', {frames: 5});
  const frameAfter = await evaluate('await wait_frames(3)\nreturn scene.frames');
  report.step = {...step, scene_before: frameBefore, scene_after: frameAfter};
  assert(step.paused && step.frame_after - step.frame_before === 5);
  assert.equal(step.engine_after - step.engine_before, 5);
  assert.equal(frameAfter - frameBefore, 5);
  await run('runtime.pause', {enabled: false});
  report.checks.push('paused step + independent scene counter');

  // The UTF-8 request spans multiple reads of the bridge's 256 KiB buffer.
  const file = local(p, 'async.txt');
  fs.writeFileSync(file, '#'+ '界'.repeat(100000)+'\nawait wait_frames(2)\nreturn scene.position');
  assert.deepEqual((await run('runtime.eval', {file})).value, value);
  await assert.rejects(evaluate('var broken ='), {errorCode: 'COMPILATION_ERROR'});
  await assert.rejects(evaluate('await wait_frames(1)\nvar d = {}\nreturn d.missing'), {errorCode: 'RUNTIME_EXCEPTION'});
  assert.equal(await evaluate('return 6 * 7'), 42);
  for(const pad of ['  ','    ','\t']){
    const code=['var n := 0','for i in 4:',pad+'if i > 0:',pad+pad+'n += i',pad+pad+'await wait_frames(1)','return [n, "a    b"]'].join('\r\n');
    assert.deepEqual(await evaluate(code),[6,'a    b']);
  }
  report.checks.push('nested eval with spaces, tabs and CRLF');
  report.checks.push('large UTF-8 async eval file', 'compile error', 'async exception + recovery');
  await shutdown();
  assert.equal(read(projectFile(p)), original);
  assert(!fs.existsSync(local(p, 'addons')));
  report.checks.push('fallback project unchanged');

  const added = await run('install', {with_runtime_autoload: true});
  assert(added.enabled && added.runtime_autoload);
  assert.equal((await run('install', {with_runtime_autoload: true})).project_changed, false);
  await session(false);
  // Visibility checks must separate the camera tests from real pixel coverage.
  // This scene has no camera until we explicitly add one below.
  const asset = (o = {}) => run('world.asset', {options: {
    path: node+'/Mount', require_collision: false, probe: false, ...o
  }});
  const camera = (o = {}) => asset({require_camera_candidate: true,...o});
  const mesh = 'scene.get_node("Mount/TestMesh")';
  await evaluate([
    'var mount := Node3D.new()', 'mount.name = "Mount"', 'scene.add_child(mount)',
    'var m := MeshInstance3D.new()', 'm.name = "TestMesh"', 'mount.add_child(m)', 'm.position = Vector3(0,0,-4)',
    'var box := BoxMesh.new()', 'var array := ArrayMesh.new()',
    'array.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES,box.get_mesh_arrays())',
    'm.mesh = array', 'm.material_override = StandardMaterial3D.new()', 'return true'
  ].join('\n'));
  const unchanged = await asset();
  assert(unchanged.passed && !unchanged.camera_check && !unchanged.meshes[0].camera_check);
  await assert.rejects(asset({camera_check:'yes'}), {errorCode:'INVALID_ARGUMENT'});
  await assert.rejects(camera({camera_check:false}), {errorCode:'INVALID_ARGUMENT'});
  const without = await camera();
  assert(!without.passed && without.failures.includes('no_camera_candidate') && without.camera_check.flags.no_active_camera === 1);
  report.checks.push('camera probe opt-in, invalid arguments, missing camera');
  await evaluate([
    'var eye := Camera3D.new()', 'eye.name = "Eye"', 'scene.add_child(eye)', 'eye.make_current()',
    'eye.cull_mask = 1','eye.far = 20', 'await wait_frames(2)', 'return eye.is_current()'
  ].join('\n'));
  const live = await camera();
  report.camera = live;
  const debug = live.meshes[0].camera_check;
  const facing = debug.materials[0].winding;
  assert(live.passed && live.camera_check.candidates === 1 && debug.center_inside && !debug.center_behind);
  assert(facing.sampled === 12 && facing.clockwise === 2 && facing.counterclockwise === 10 && !facing.not_classified);
  assert.equal(debug.materials[0].cull_mode,'back');
  report.checks.push('on-axis box and all projected triangle directions');
  const change = code => evaluate('var m = '+mesh+'\n'+code+'\nreturn true');
  const negative = async (code, reason) => {
    await change(code);
    const r = await camera();
    assert(!r.passed && r.camera_check.flags[reason] === 1 && r.camera_check.candidates === 0, JSON.stringify(r));
    return r.meshes[0].camera_check;
  };
  const hidden = await negative('m.get_parent().visible = false','hidden_in_tree');
  assert.equal(hidden.hidden_by,node+'/Mount');
  const soft = await asset({camera_check:true});
  assert(soft.passed && soft.camera_check.candidates === 0);
  await negative('m.get_parent().visible = true\nm.layers = 2','camera_layer_mismatch');
  await negative('m.layers = 1\nm.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_SHADOWS_ONLY','shadows_only');
  const back = await negative('m.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON\nm.position.z = 4','bounds_outside_frustum');
  assert(back.center_behind && !back.center_px && back.outside_planes.includes('near'));
  const far = await negative('m.position.z = -30','bounds_outside_frustum');
  assert(far.outside_planes.includes('far'));
  const side = await negative('m.position = Vector3(100,0,-4)','bounds_outside_frustum');
  assert(side.outside_planes.includes('right'));
  report.checks.push('hidden ancestor and optional warning-only result', 'mask, shadow-only, near/far/side planes');
  await change([
    'm.custom_aabb = AABB(Vector3(-101,-1,-1),Vector3(2,2,2))',
    'm.material_override.cull_mode = BaseMaterial3D.CULL_FRONT'
  ].join('\n'));
  const custom = await camera();
  const hit = custom.meshes[0].camera_check;
  assert(custom.passed && hit.custom_aabb && hit.materials[0].cull_mode === 'front');
  await change('m.custom_aabb = AABB()\nm.position = Vector3(0,0,-4)\nm.scale.x = -1');
  const mirrored = (await camera()).meshes[0].camera_check;
  assert(mirrored.mirrored && mirrored.materials[0].winding.counterclockwise === 2);
  report.checks.push('custom AABB, material cull setting, mirrored transform');
  await shutdown();
  const removed = await run('uninstall');
  assert(!removed.installed && !removed.enabled && !removed.runtime_autoload);
  assert.equal(read(projectFile(p)), original);
  report.checks.push('explicit autoload idempotent install', 'single runtime bridge', 'uninstall restores project');
  report.ok = true;
} catch (err) {
  report.error = {...errorResult(err), stack: err.stack};
} finally {
  try {
    if (alive(pid)) {
      try { await shutdown(); }
      catch (err) {
        report.shutdown_error = err.message;
        if (alive(pid)) process.kill(pid);
        for (let i = 0; i < 50 && alive(pid); i++) await delay(100);
      }
    }
    report.process_exited = !alive(pid);
    if (report.process_exited && path.dirname(scratch) === out && path.basename(scratch).startsWith('runtime-fixture-')) {
      fs.rmSync(scratch, {recursive: true, maxRetries: 6, retryDelay: 200});
    }
  } catch (err) { report.cleanup_error = err.message; }
  report.fixture_removed = !fs.existsSync(scratch);
  report.ok &&= report.process_exited && report.fixture_removed;
  fs.writeFileSync(path.join(out, 'runtime_extra.json'), JSON.stringify(report, null, 2)+'\n');
  console.log(JSON.stringify(report));
  process.exitCode = report.ok ? 0 : 6;
}
