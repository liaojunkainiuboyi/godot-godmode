// Exercises destructive editor operations exclusively in a fresh fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { alive, install, local, projectFile, read, state } from '../lib/config.mjs';
import { cli } from '../lib/commands.mjs';
import { rpc, stop } from '../lib/bridge-client.mjs';

const out = path.join(import.meta.dirname, 'out');
fs.mkdirSync(out, {recursive: true});
const scratch = fs.mkdtempSync(path.join(out, 'editor-fixture-'));
const p = {project_path: scratch, timeout: 60000};
const launchEditor = (...flags) => cli([
  '--project-path', scratch, '--timeout', String(p.timeout), 'editor', 'launch',
  '--lsp-port', '17405', '--dap-port', '17406', '--wait', ...flags
]);
const report = {ok: false, checks: []};
const call = (method, params = {}) => rpc(p, 'editor', method, params);
const get = node => call('node.get', {path: node});
const missing = node => assert.rejects(get(node), /Node not found/);
const undo = () => call('editor.undo');
const redo = () => call('editor.redo');
const scene = 'res://fixture.tscn';
const entry = local(p, 'fixture_entry.gd');
const guard = state(p, 'guard');
const sourceFiles = [projectFile(p), local(p, scene), entry];
const writeBits = () => sourceFiles.map(file => fs.statSync(file).mode & 0o222);
let pid;

async function quitEditor() {
  const result = await stop(p, 'editor');
  assert.equal(result.forced, false);
  assert.equal(alive(pid), false);
  assert.equal(fs.existsSync(state(p, 'editor')), false);
  assert.equal(fs.existsSync(guard), false);
}

try {
  fs.writeFileSync(projectFile(p), [
    'config_version=5', '', '[application]', 'config/name="Godot Pipeline Editor Fixture"',
    'config/features=PackedStringArray("4.6", "GL Compatibility")',
    'run/main_scene="'+scene+'"', '', '[rendering]', 'renderer/rendering_method="gl_compatibility"', ''
  ].join('\n'));
  fs.writeFileSync(local(p, scene), [
    '[gd_scene format=3]', '', '[node name="Fixture" type="Node3D"]', '',
    '[node name="Destination" type="Node3D" parent="."]', ''
  ].join('\n'));
  fs.writeFileSync(local(p, 'fixture_lib.gd'), 'extends RefCounted\nconst PREFIX = "验证"\n');
  fs.writeFileSync(entry, [
    'extends RefCounted', 'const Lib = preload("fixture_lib.gd")',
    'func run(label: String):', '\tawait Engine.get_main_loop().process_frame',
    '\treturn Lib.PREFIX + label', ''
  ].join('\n'));
  assert.equal(install(p).enabled, true);
  const session = await launchEditor();
  assert(!session.reused);
  pid = report.pid = session.pid;
  assert.equal(session.read_only, false);
  assert.equal((await call('editor.status')).read_only, false);
  assert.equal(fs.existsSync(guard), false);
  assert(writeBits().every(bits => bits & 0o200));
  const profile = await call('editor.eval', {code: 'return OS.get_environment("APPDATA")'});
  assert.equal(profile.value, process.env.APPDATA ?? '');
  report.checks.push('default launch writable, inherited APPDATA');
  if (session.scene !== scene) await call('editor.open_scene', {path: scene});
  assert.equal((await call('editor.status')).scene, scene);
  assert.equal((await call('editor.set_auto_tick', {enabled: true})).auto_tick, true);
  assert((await call('resource.list', {dir: 'res://', ext: '.tscn'})).files.includes(scene));
  report.checks.push('launch', 'set_auto_tick', 'resource.list');

  const position = {type: 'Vector3', args: [1, 2, 3]};
  const created = await call('node.create', {parent: '.', name: 'Mover', type: 'Node3D', props: {position}});
  assert.deepEqual((await get(created.path)).properties.position, position);
  await undo();
  await missing('Mover');
  assert.deepEqual((await call('editor.status')).unsaved_scenes, []);
  await redo();
  assert.deepEqual((await get('Mover')).properties.position, position);
  report.checks.push('node.create', 'node.get', 'undo', 'redo');

  await call('node.set_prop', {path: 'Mover', prop: 'visible', value: false});
  assert.equal((await get('Mover')).properties.visible, false);
  await undo();
  assert.equal((await get('Mover')).properties.visible, true);
  await redo();
  const moved = 'Destination/Mover';
  await call('node.reparent', {path: 'Mover', new_parent: 'Destination'});
  await missing('Mover');
  assert.equal((await get(moved)).properties.visible, false);
  await undo();
  assert.equal((await get('Mover')).name, 'Mover');
  await redo();
  await call('node.delete', {path: 'Destination'});
  await missing(moved);
  await undo();
  assert.deepEqual((await get(moved)).properties.position, position);
  report.checks.push('node.set_prop', 'node.reparent', 'node.delete', 'undo subtree');

  const link = {source: 'Destination', signal: 'visibility_changed', target: moved, method: 'hide'};
  const connected = async () => {
    const {signals} = await call('signal.list', {path: link.source});
    return signals.find(s => s.name === link.signal).connections.some(c =>
      c.method === link.method && c.target.endsWith('/'+moved));
  };
  assert.equal((await call('signal.connect', link)).connected, true);
  assert.equal(await connected(), true);
  assert.equal((await call('signal.disconnect', link)).connected, false);
  assert.equal(await connected(), false);
  await undo();
  assert.equal(await connected(), true);
  report.checks.push('signal.connect', 'signal.list', 'signal.disconnect', 'undo signal');

  const result = await call('editor.run_script', {file: entry, args: ['通过']});
  if(result.value!=='验证通过') {
    report.script_result=result;
    report.debug_logs=(await call('editor.logs',{limit:12})).logs;
  }
  assert.equal(result.value, '验证通过');
  report.checks.push('async run_script with relative preload');
  assert.equal((await call('editor.save_scene')).saved, scene);
  const stored = read(local(p, scene));
  assert.match(stored, /\[node name="Mover"[^\]]*parent="Destination"/);
  assert.match(stored, /visible = false/);
  assert.match(stored, /\[connection signal="visibility_changed"[^\]]*to="Destination\/Mover"[^\]]*method="hide"/);
  assert.deepEqual((await call('editor.status')).unsaved_scenes, []);
  report.checks.push('save_scene persisted node, property and signal in fixture');
  const image = await call('editor.capture', {view:'2d',output_path:path.join(scratch,'.godot','test.png'),max_resolution:480});
  assert.ok(image.width>0 && image.height>0 && fs.existsSync(image.path));
  report.checks.push('2D viewport capture');
  await call('editor.reload_fs');
  for(let i=0;i<80 && !(await call('editor.status')).ready;i++) await delay(100);
  assert.equal((await call('editor.status')).ready,true);
  await call('editor.play',{scene});
  for(let i=0;i<50 && !(await call('editor.status')).playing;i++) await delay(100);
  assert.equal((await call('editor.status')).playing,true);
  await delay(1300);
  await call('editor.stop');
  for(let i=0;i<50 && (await call('editor.status')).playing;i++) await delay(100);
  assert.equal((await call('editor.status')).playing,false);
  report.checks.push('reload_fs','editor.play','editor.stop');
  await quitEditor();
  report.checks.push('editor.quit');

  const permissions = writeBits();
  assert(permissions.every(bits => bits & 0o200));
  const contents = sourceFiles.map(read);
  const protectedSession = await launchEditor('--read-only');
  assert(!protectedSession.reused);
  pid = report.read_only_pid = protectedSession.pid;
  assert.equal(protectedSession.read_only, true);
  if (protectedSession.scene !== scene) await call('editor.open_scene', {path: scene});
  const protectedStatus = await call('editor.status');
  assert.equal(protectedStatus.read_only, true);
  assert.equal(protectedStatus.scene, scene);
  assert(fs.existsSync(guard));
  assert(writeBits().every(bits => bits === 0));
  report.checks.push('--read-only protects project, scene and script');
  await assert.rejects(call('editor.save_scene'), {errorCode: 'RUNTIME_EXCEPTION', message: /protected from scene writes/});
  await assert.rejects(call('editor.play', {scene}), {errorCode: 'RUNTIME_EXCEPTION', message: /protected from auto-save/});
  assert.equal((await call('editor.status')).playing, false);
  report.checks.push('read-only blocks save_scene and editor.play');
  await quitEditor();
  assert.deepEqual(writeBits(), permissions);
  assert.deepEqual(sourceFiles.map(read), contents);
  report.checks.push('read-only quit restores write permissions and preserves contents');
  report.ok = true;
} catch (err) {
  report.error = {message: err.message, errorCode: err.errorCode, details: err.details, stack: err.stack};
} finally {
  if (pid && alive(pid)) {
    try {
      await quitEditor();
    } catch (err) {
      report.ok = false;
      report.shutdown_error = err.message;
      if (alive(pid)) process.kill(pid);
      for (let i = 0; i < 30 && alive(pid); i++) await delay(100);
    }
  }
  report.process_exited = !alive(report.pid) && !alive(report.read_only_pid);
  // A failed launch or forced shutdown may still have a detached guard restoring files.
  for (let i = 0; i < 30 && fs.existsSync(guard); i++) await delay(100);
  report.guard_released = !fs.existsSync(guard);
  if (report.process_exited && report.guard_released && path.dirname(scratch) === out && path.basename(scratch).startsWith('editor-fixture-')) {
    fs.rmSync(scratch, {recursive: true, maxRetries: 4, retryDelay: 200});
  }
  report.fixture_removed = !fs.existsSync(scratch);
  report.ok &&= report.process_exited && report.fixture_removed;
  fs.writeFileSync(path.join(out, 'editor_extra.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  process.exitCode = report.ok ? 0 : 6;
}
