// Self-contained verification of multi-instance runtime control & live GDScript hot-reload.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const TOOL = path.resolve(import.meta.dirname, '..');
const CLI = path.join(TOOL, 'bin', 'godot-pipeline.mjs');
const MCP = path.join(TOOL, 'bin', 'godot-pipeline-mcp.mjs');
const OUT = path.join(TOOL, 'tests', 'out');

fs.mkdirSync(OUT, { recursive: true });

function runCli(args, expectExit = 0) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
  });
  const parsed = JSON.parse((r.stdout || '{}').trim());
  if (expectExit !== null) {
    assert.equal(r.status, expectExit, `Expected exit ${expectExit}, got ${r.status}: ${r.stdout} ${r.stderr}`);
  }
  return { exit: r.status, data: parsed };
}

function horizDist(a, b) {
  return Math.hypot(b[0] - a[0], b[2] - a[2]);
}

async function verifyMcpSchemas() {
  const child = spawn(process.execPath, [MCP], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  rl.on('line', line => {
    const msg = JSON.parse(line);
    const fn = pending.get(msg.id);
    if (fn) { pending.delete(msg.id); fn(msg); }
  });
  const send = (id, method, params = {}) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('MCP timeout: ' + method)), 15000);
    pending.set(id, msg => { clearTimeout(t); resolve(msg); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    const init = await send(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'verify', version: '1.0' } });
    assert.equal(init.result?.serverInfo?.name, 'godot-pipeline');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const list = await send(2, 'tools/list', {});
    const tools = list.result.tools;
    assert.equal(tools.length, 23, 'Full MCP mode exposes 23 tools');
    const byName = Object.fromEntries(tools.map(t => [t.name, t.inputSchema]));
    assert.ok(byName.godot_runtime_launch.properties.instance, 'runtime_launch has instance');
    assert.ok(byName.godot_runtime_stop.properties.instance && byName.godot_runtime_stop.properties.all, 'runtime_stop has instance and all');
    assert.ok(byName.godot_runtime_inspect.properties.op.enum.includes('instances'), 'runtime_inspect has instances');
    assert.ok(byName.godot_runtime_inspect.properties.op.enum.includes('reload_script'), 'runtime_inspect has reload_script');
    assert.ok(byName.godot_runtime_inspect.properties.keep_state, 'runtime_inspect has keep_state');
    return { tool_count: tools.length, multi_instance_exposed: true, reload_script_exposed: true };
  } finally {
    child.kill();
  }
}

async function verifyMultiInstanceTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-multi-'));
  try {
    fs.writeFileSync(path.join(dir, 'project.godot'), [
      'config_version=5',
      '',
      '[application]',
      'config/name="MultiInstanceTest"',
      'run/main_scene="res://main.tscn"',
      '',
      '[input]',
      'move_forward={',
      '"deadzone": 0.2,',
      '"events": [Object(InputEventKey,"resource_local_to_scene":false,"resource_name":"","device":-1,"window_id":0,"alt_pressed":false,"shift_pressed":false,"ctrl_pressed":false,"meta_pressed":false,"pressed":false,"keycode":87,"physical_keycode":87,"key_label":0,"unicode":119,"location":0,"echo":false,"script":null)]',
      '}',
      '',
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(dir, 'mover.gd'), [
      'extends CharacterBody3D',
      'func _physics_process(delta: float) -> void:',
      '\tif Input.is_action_pressed("move_forward"):',
      '\t\tglobal_position.z += 3.0 * delta',
      '',
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(dir, 'main.tscn'), [
      '[gd_scene load_steps=3 format=3]',
      '',
      '[ext_resource type="Script" path="res://mover.gd" id="1"]',
      '[sub_resource type="BoxMesh" id="BoxMesh_1"]',
      '',
      '[node name="Main" type="Node3D"]',
      '',
      '[node name="Light" type="DirectionalLight3D" parent="."]',
      'transform = Transform3D(0.866, -0.354, 0.354, 0, 0.707, 0.707, -0.5, -0.612, 0.612, 0, 5, 0)',
      '',
      '[node name="Cube" type="MeshInstance3D" parent="."]',
      'mesh = SubResource("BoxMesh_1")',
      'transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 3)',
      '',
      '[node name="Player" type="CharacterBody3D" parent="."]',
      'script = ExtResource("1")',
      '',
      '[node name="Cam" type="Camera3D" parent="Player"]',
      'transform = Transform3D(-1, 0, 0, 0, 1, 0, 0, 0, -1, 0, 1.2, 0)',
      'current = true',
      '',
    ].join('\n'), 'utf8');

    runCli(['--project-path', dir, 'install']);
    runCli(['--project-path', dir, 'runtime', 'status', '--instance', '../bad'], 2);
    runCli(['--project-path', dir, 'runtime', 'status', '--instance', 'launch'], 2);
    runCli(['--project-path', dir, 'runtime', 'stop', '--instance', 'p1', '--all'], 2);

    const p1 = runCli(['--project-path', dir, '--timeout', '60000', 'runtime', 'launch', '--instance', 'p1', '--wait']).data;
    const p2 = runCli(['--project-path', dir, '--timeout', '60000', 'runtime', 'launch', '--instance', 'p2', '--wait']).data;
    assert.equal(p1.instance, 'p1');
    assert.equal(p2.instance, 'p2');
    assert.notEqual(p1.pid, p2.pid);
    assert.notEqual(p1.port, p2.port);

    const instList = runCli(['--project-path', dir, 'runtime', 'instances']).data;
    assert.equal(instList.count, 2);
    assert.deepEqual(instList.instances.map(x => x.instance), ['p1', 'p2']);

    const playerPath = '/root/Main/Player';
    const p1Before = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'p1', '--path', playerPath, '--prop', 'global_position']).data.value.args;
    const p2Before = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'p2', '--path', playerPath, '--prop', 'global_position']).data.value.args;

    runCli(['--project-path', dir, 'runtime', 'input', '--instance', 'p1', '--action', 'move_forward', '--mode', 'hold', '--duration-ms', '500']);

    const p1After = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'p1', '--path', playerPath, '--prop', 'global_position']).data.value.args;
    const p2After = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'p2', '--path', playerPath, '--prop', 'global_position']).data.value.args;

    const d1 = horizDist(p1Before, p1After);
    const d2 = horizDist(p2Before, p2After);
    assert.ok(d1 > 0.3, `Expected p1 displacement > 0.3m, got ${d1}`);
    assert.ok(d2 < 0.01, `Expected p2 stationary (< 0.01m), got ${d2}`);

    const stopped = runCli(['--project-path', dir, 'runtime', 'stop', '--all']).data;
    assert.equal(stopped.stopped_all, true);
    assert.equal(stopped.count, 2);
    return { p1: { pid: p1.pid, port: p1.port, meters: d1 }, p2: { pid: p2.pid, port: p2.port, meters: d2 }, stopped_all: stopped.count };
  } finally {
    try { runCli(['--project-path', dir, 'runtime', 'stop', '--all'], null); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
}

async function verifyHotReloadTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-hotreload-'));
  try {
    fs.writeFileSync(path.join(dir, 'project.godot'), [
      'config_version=5',
      '',
      '[application]',
      'config/name="HotReloadTest"',
      'run/main_scene="res://main.tscn"',
      '',
    ].join('\n'), 'utf8');

    const scriptPath = path.join(dir, 'live_actor.gd');
    fs.writeFileSync(scriptPath, [
      'extends Node',
      'var counter: int = 42',
      'func get_tag() -> String:',
      '\treturn "v1"',
      '',
    ].join('\n'), 'utf8');

    fs.writeFileSync(path.join(dir, 'main.tscn'), [
      '[gd_scene load_steps=2 format=3]',
      '',
      '[ext_resource type="Script" path="res://live_actor.gd" id="1"]',
      '',
      '[node name="Main" type="Node"]',
      'script = ExtResource("1")',
      '',
    ].join('\n'), 'utf8');

    runCli(['--project-path', dir, 'install']);
    const launched = runCli(['--project-path', dir, '--timeout', '60000', 'runtime', 'launch', '--instance', 'hot', '--wait']).data;
    assert.equal(launched.instance, 'hot');

    const tag1 = runCli(['--project-path', dir, 'runtime', 'call', '--instance', 'hot', '--path', '/root/Main', '--method', 'get_tag']).data.value;
    assert.equal(tag1, 'v1');
    runCli(['--project-path', dir, 'runtime', 'set_prop', '--instance', 'hot', '--path', '/root/Main', '--prop', 'counter', '--value', '99']);

    fs.writeFileSync(scriptPath, [
      'extends Node',
      'var counter: int = 42',
      'func get_tag() -> String:',
      '\treturn "v2_hot_reloaded"',
      'func compute(delta: int) -> int:',
      '\treturn counter + delta',
      '',
    ].join('\n'), 'utf8');

    const reloaded = runCli(['--project-path', dir, 'runtime', 'reload_script', '--instance', 'hot', '--file', 'res://live_actor.gd', '--keep-state', 'true']).data;
    assert.equal(reloaded.reloaded, true);
    assert.equal(reloaded.keep_state, true);
    assert.ok(reloaded.affected_count >= 1);

    const tag2 = runCli(['--project-path', dir, 'runtime', 'call', '--instance', 'hot', '--path', '/root/Main', '--method', 'get_tag']).data.value;
    const c2 = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'hot', '--path', '/root/Main', '--prop', 'counter']).data.value;
    const sum = runCli(['--project-path', dir, 'runtime', 'call', '--instance', 'hot', '--path', '/root/Main', '--method', 'compute', '--args', '[1]']).data.value;
    assert.equal(tag2, 'v2_hot_reloaded');
    assert.equal(c2, 99);
    assert.equal(sum, 100);

    fs.writeFileSync(scriptPath, 'extends Node\nfunc broken( -> :\n\tpass\n', 'utf8');
    const bad = runCli(['--project-path', dir, 'runtime', 'reload_script', '--instance', 'hot', '--file', 'res://live_actor.gd'], 6).data;
    assert.equal(bad.errorCode, 'COMPILATION_ERROR');
    assert.equal(bad.details?.rolled_back, true);

    const tagAfterRollback = runCli(['--project-path', dir, 'runtime', 'call', '--instance', 'hot', '--path', '/root/Main', '--method', 'get_tag']).data.value;
    const cAfterRollback = runCli(['--project-path', dir, 'runtime', 'get_prop', '--instance', 'hot', '--path', '/root/Main', '--prop', 'counter']).data.value;
    assert.equal(tagAfterRollback, 'v2_hot_reloaded');
    assert.equal(cAfterRollback, 99);

    runCli(['--project-path', dir, 'runtime', 'stop', '--instance', 'hot']);
    return { pid: launched.pid, tag_before: tag1, tag_after: tag2, mutated_state_preserved: c2 === 99, new_method_sum: sum, syntax_error_rolled_back: true };
  } finally {
    try { runCli(['--project-path', dir, 'runtime', 'stop', '--all'], null); } catch {}
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
}

const result = {
  ok: true,
  checks: ['mcp 23 tools', 'multi-instance independent input & stop all', 'live script reload + keep_state + rollback'],
  mcp: await verifyMcpSchemas(),
  multi_instance: await verifyMultiInstanceTempProject(),
  hot_reload: await verifyHotReloadTempProject(),
};
fs.writeFileSync(path.join(OUT, 'multi_and_reload.json'), JSON.stringify(result, null, 2), 'utf8');
console.log(JSON.stringify(result, null, 2));
