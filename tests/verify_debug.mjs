// Isolated integration test. The sample project and all ports are disposable.
import {checkDapTiming} from './dap-timing.mjs';
import {alias} from '../lib/studio/legacy-path.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { godot, root, atomic, alive } from '../lib/config.mjs';

const out = path.join(root, 'tests', 'out');
const exe = godot({}, true).replace(/_console\.exe$/i, '.exe');
const run = promisify(execFile);

async function ports() {
  const sockets = [];
  try {
    for (let i = 0; i < 3; i++) {
      const listener = net.createServer().listen(0, '127.0.0.1');
      sockets.push(listener);
      await once(listener, 'listening');
    }
    return sockets.map(s => s.address().port);
  } finally {
    for (const server of sockets) server.close();
  }
}

function fixture(dir) {
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body.join('\n') + '\n');
  write('project.godot', [
    'config_version=5', '[application]', 'config/name="godot-pipeline-debug-test"',
    'run/main_scene="res://main.tscn"', '[rendering]', 'renderer/rendering_method="gl_compatibility"'
  ]);
  write('main.tscn', [
    '[gd_scene load_steps=2 format=3]', '[ext_resource type="Script" path="res://main.gd" id="1"]',
    '[node name="Main" type="Node"]', 'script = ExtResource("1")'
  ]);
  write('main.gd', [
    'extends Node', '', 'var tick = 0', 'func _process(_delta):',
    '\tvar value = 21', '\ttick += calculate(value)',
    '\tif tick == 21:', '\t\tprint("GP_SAMPLE_READY")', '',
    'func calculate(value):', '\tvar local = value', '\treturn local'
  ]);
}

async function poll(test, label, ms = 10000) {
  const until = Date.now() + ms;
  do {
    const result = await test();
    if (result) return result;
    await delay(80);
  } while (Date.now() < until);
  throw Error('Timed out waiting for ' + label);
}

async function check() {
  fs.mkdirSync(out, { recursive: true });
  const real = fs.mkdtempSync(path.join(out, 'debug-'));
  fixture(real);
  const legacy=/^4\.4\./m.test((await run(exe,['--version'],{windowsHide:true})).stdout)&&/[^\x00-\x7f]/.test(real);
  const dir=legacy?alias({project_path:real},{apply:true}).project_path:real;
  const file = path.join(dir, 'main.gd');
  const report = { ok: false, engine: exe, pids: [] };
  const children = [];
  let log = '';
  async function launch(...args) {
    const child = spawn(exe, ['--headless', '--path', dir, ...args], { windowsHide: true, cwd: dir });
    children.unshift(child);
    child.stdout.on('data', chunk => { log = (log + chunk).slice(-8000); });
    child.stderr.on('data', chunk => { log = (log + chunk).slice(-8000); });
    await once(child, 'spawn');
    report.pids.push(child.pid);
  }
  try {
    report.timing = await checkDapTiming(real);
    report.project=real; if(legacy)report.temporary_alias=dir;
    const [lp, dp, remote] = await ports();
    const host = 'tcp://127.0.0.1:' + remote;
    report.ports = { lsp: lp, dap: dp, remote };
    await launch('--editor', '--lsp-port', String(lp), '--dap-port', String(dp), '--debug-server', host);
    // Each request is a separate CLI process, including requests at a breakpoint.
    async function cli(group, command, ...args) {
      try {
        const { stdout } = await run(process.execPath, [
          path.join(root, 'bin', 'godot-pipeline.mjs'), group, command, '--project-path', dir,
          '--port', String(group === 'debug' ? dp : lp), '--timeout', '8000', ...args
        ], { windowsHide: true, timeout: 12000 });
        const result = JSON.parse(stdout);
        assert.equal(result.ok, true);
        return result;
      } catch (e) {
        if (e.stdout) throw Object.assign(Error(e.stdout), JSON.parse(e.stdout));
        throw e;
      }
    }
    const debug = (...args) => cli('debug', ...args);
    const hello = await poll(async () => {
      try { return await cli('lsp', 'ping'); }
      catch (e) { if (e.errorCode !== 'BRIDGE_UNREACHABLE') throw e; }
    }, 'editor LSP', 30000);
    assert.equal(hello.initialized, true);
    const { symbols } = await cli('lsp', 'symbols', '--file', 'res://main.gd');
    const names = symbols.flatMap(s => s.children ?? []).map(s => s.name);
    assert(names.includes('calculate'));
    const { diagnostics } = await cli('lsp', 'diagnostics', '--file', file);
    assert.deepEqual(diagnostics, []);
    report.lsp = { initialized: hello.initialized, symbols: names, diagnostics };

    const focus=['--file',file,'--line','5','--character','12'];
    const definition=await cli('lsp','definition',...focus);
    const references=await cli('lsp','references',...focus);
    const preview=await cli('lsp','rename',...focus,'--new-name','renamed_calc');
    report.navigation={definition:definition.definition,references:references.references,preview};
    assert(definition.definition && references.references.length>=2 && !preview.applied && preview.edit_count===2, JSON.stringify(report.navigation));
    assert(!fs.readFileSync(file,'utf8').includes('renamed_calc'));
    const probe = await debug('probe');
    assert(probe.initialized && probe.threads.length);
    await launch('--remote-debug', host);
    await poll(() => log.includes('GP_SAMPLE_READY'), 'sample player');
    const { breakpoints, session_pid } = await debug('breakpoints', '--file', 'main.gd', '--lines', '6');
    report.session_pid = session_pid;
    assert(alive(session_pid));
    assert(breakpoints[0]?.verified);
    const first = await poll(async () => {
      const stack = await debug('stack');
      return stack.stackFrames.length && stack;
    }, 'breakpoint stop');
    assert.equal(first.stackFrames[0].line, 6);
    const vars = await debug('vars');
    const value = vars.scopes.flatMap(s => s.variables).find(v => v.name === 'value')?.value;
    assert.equal(value, '21');
    const evaluated = await debug('eval', '--expr', 'value + 21');
    assert.equal(evaluated.result, '42');
    const steps = [];
    for (const mode of ['into', 'out', 'over']) {
      const { steps: count, stackFrames } = await debug('step', '--mode', mode);
      const { line, name } = stackFrames[0];
      steps.push({ mode, count, line, name, depth: stackFrames.length });
    }
    assert.deepEqual(steps.map(s => s.depth), [2, 1, 1]);
    assert.equal(steps[0].name, 'calculate');
    const cleared = await debug('breakpoints', '--file', file, '--lines', 'none');
    assert.deepEqual(cleared.breakpoints, []);
    const { continued } = await debug('continue');
    assert.equal(continued, true);
    await poll(async () => !(await debug('stack')).stackFrames.length, 'resume');
    report.dap = { initialized: probe.initialized, threads: probe.threads, breakpoint: 6, value,
      evaluated: evaluated.result, steps, cleared: true, continued };
    const applied=await cli('lsp','rename',...focus,'--new-name','renamed_calc','--apply');
    assert(applied.applied && fs.readFileSync(file,'utf8').match(/renamed_calc/g)?.length===2);
    assert(fs.readFileSync(path.join(applied.backup,'main.gd'),'utf8').includes('func calculate'));
    report.navigation.applied=applied.applied;
    report.ok = true;
  } catch (err) {
    Object.assign(report, { message: err.message, log });
  } finally {
    for (const child of children) {
      if (child.pid && child.exitCode == null && child.signalCode == null) {
        const closed = once(child, 'close');
        child.kill();
        await closed;
      }
    }
    if(legacy)assert(alias({project_path:real},{action:'close',alias:dir,apply:true}).closed);
    if (path.dirname(real) !== out || !path.basename(real).startsWith('debug-')) throw Error('Invalid scratch path');
    fs.rmSync(real, { recursive: true, maxRetries: 3 });
    for (let i = 0; i < 40 && alive(report.session_pid); i++) await delay(50);
    report.cleaned = children.every(child => child.exitCode != null || child.signalCode != null)
      && !fs.existsSync(dir) && !fs.existsSync(real) && !alive(report.session_pid);
    report.ok &&= report.cleaned;
  }
  atomic(path.join(out, 'debug.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  if (!report.ok) process.exitCode = 6;
}

await check();
