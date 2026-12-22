import {pipeName,serve,sendLocal} from './local-session.mjs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ProtocolSocket, protocolError } from './protocol-socket.mjs';

import { abortSignal } from './requests.mjs';

const self = fileURLToPath(import.meta.url);
const timedOut = () => protocolError('DAP command deadline exceeded', 'TIMEOUT');

class Session {
  seq = 0;
  stopped = null;
  eventId = 0;
  generation = 0;

  constructor(port) {
    this.port = port;
    this.wire = new ProtocolSocket(port, 'DAP');
    this.wire.onmessage = msg => {
      if (msg.event === 'stopped') {
        this.generation++;
        this.stopped = msg.body;
        this.eventId++;
      } else if (['continued', 'terminated', 'exited'].includes(msg.event)) {
        this.generation++;
        this.stopped = null;
      }
    };
  }

  async request(command, args = {}) {
    if (Date.now() >= this.until) throw timedOut();
    const seq = ++this.seq;
    this.wire.send({ seq, type: 'request', command, arguments: args });
    const result = await this.wire.wait(
      m => m.type === 'response' && m.request_seq === seq, this.until, command);
    if (!result.success) {
      const reason = result.body?.error ?? result.message ?? result;
      throw Object.assign(protocolError('DAP ' + command + ': ' + JSON.stringify(reason)),
        { dapId: result.body?.error?.id });
    }
    return result.body ?? {};
  }

  async readVariables(frameId, generation) {
    const checkFrame = () => {
      if (this.generation !== generation) {
        throw protocolError('The paused frame changed during the variable read. Inspect the current stack again.');
      }
    };
    checkFrame();
    const { scopes } = await this.request('scopes', { frameId });
    checkFrame();
    if (!Array.isArray(scopes) || !scopes.length) throw protocolError('No scopes for the current stack frame');
    // Godot can acknowledge scopes before the remote stack variables arrive.
    // req_variables returns UNKNOWN (id 0) for a reference not yet in its table.
    // Only repeat the read of that exact reference, in the same stop, never
    // scopes (which starts another dump), evaluate, or any execution command.
    let read_retries = 0;
    for (const scope of scopes) {
      const ref = scope.variablesReference;
      if (!Number.isSafeInteger(ref) || ref <= 0) throw protocolError('Invalid scope reference');
      for (;;) {
        checkFrame();
        try {
          const { variables } = await this.request('variables', { variablesReference: ref });
          checkFrame();
          if (!Array.isArray(variables)) throw protocolError('Missing scope variables');
          scope.variables = variables;
          break;
        } catch (err) {
          checkFrame();
          const wait = [12, 24, 48, 96, 160, 240, 320][read_retries];
          if (err.dapId !== 0 || !wait || Date.now() + wait >= this.until) throw err;
          read_retries++;
          await delay(wait);
        }
      }
    }
    return { port: this.port, frameId, scopes, read_retries };
  }

  async run(command, p, until) {
    this.until = until;
    if (!this.capabilities) {
      this.capabilities = await this.request('initialize', {
        clientID: 'godot-pipeline', adapterID: 'godot', pathFormat: 'path',
        linesStartAt1: true, columnsStartAt1: true, supportsVariableType: true
      });
    }
    const port = this.port;
    if (command === 'probe') {
      const { threads } = await this.request('threads');
      return { port, initialized: true, capabilities: this.capabilities, threads, stopped: this.stopped };
    }
    if (command === 'breakpoints') {
      const source = { name: path.basename(p.file), path: p.file.replaceAll('\\', '/'), checksums: [] };
      const lines = p.lines;
      const response = await this.request('setBreakpoints', {
        source, lines, breakpoints: lines.map(line => ({ line })), sourceModified: false
      });
      if (!this.configured) {
        await this.request('configurationDone');
        this.configured = true;
      }
      return { port, ...response };
    }

    const threadId = this.stopped?.threadId ?? 1;
    const stack = async () => (await this.request('stackTrace', { threadId })).stackFrames;
    const generation = this.generation;
    const stackFrames = await stack();
    if (command === 'stack') return { port, stackFrames, stopped: this.stopped };
    // Attaching after a stop can miss the original stack dump. In this case
    // continue can still be used to reach the next breakpoint.
    if (command === 'continue') {
      if (!this.stopped && !stackFrames.length) await this.request('attach');
      await this.request('continue', { threadId });
      return { port, continued: true, threadId };
    }
    if (!stackFrames.length) {
      throw protocolError('No paused GDScript stack. Use debug breakpoints before editor play and wait for a breakpoint.');
    }
    const frameId = stackFrames[0].id;
    if (command === 'eval') {
      const result = await this.request('evaluate', { frameId, expression: p.expr, context: 'watch' });
      return { port, frameId, ...result };
    }
    if (command === 'vars') return this.readVariables(frameId, generation);
    if (command !== 'step') throw protocolError('Unknown DAP command');

    // Godot 4.8 implements next and stepIn, but does not respond to stepOut.
    // Step over one statement at a time, preserving any intervening stop.
    if (p.mode === 'out' && stackFrames.length < 2) {
      throw protocolError('Cannot step out of the outermost GDScript frame. Use debug continue.');
    }
    let steps = 0, frames;
    do {
      const before = this.eventId;
      await this.request(p.mode === 'into' ? 'stepIn' : 'next', { threadId });
      if (before === this.eventId) {
        const event = await this.wire.wait(m => ['stopped', 'terminated', 'exited'].includes(m.event),
          this.until, 'stopped after step');
        if (event.event !== 'stopped') throw protocolError('Debuggee exited during step');
      }
      steps++;
      frames = await stack();
      if (this.stopped?.reason !== 'step') break;
    } while (p.mode === 'out' && frames.length >= stackFrames.length);
    return { port, mode: p.mode, steps, stopped: this.stopped, stackFrames: frames };
  }
}

// Godot discards its DAP frame/variable tables when the last TCP peer leaves.
// Keep only breakpoint sessions open across short CLI processes. A private
// named pipe serializes commands. No new TCP listener or project file is needed.
export async function dap(command, p) {
  const port = p.port ?? 6006;
  const until = Date.now() + (p.timeout ?? 10000);
  const pipe = pipeName(p.project_path, port);
  const { file, lines, mode, expr } = p;
  const request = JSON.stringify({ command, p: { file, lines, mode, expr }, until }) + '\n';
  const existing = await sendLocal(pipe, request, until);
  if (existing) return existing;
  if (command === 'breakpoints' && lines.length) {
    const worker = spawn(process.execPath, [self, '--session', pipe, String(port)], {
      windowsHide: true, stdio: 'ignore', detached: true
    });
    let failed;
    worker.on('error', err => { failed = err; });
    worker.unref();
    while (Date.now() < until) {
      if (failed) throw protocolError(failed.message);
      await delay(25);
      const result = await sendLocal(pipe, request, until);
      if (result) return result;
    }
    throw timedOut();
  }
  // A newly started editor can bring up its DAP listener after its LSP.
  // Only a rejected connection to a read-only probe can be retried. Once
  // connected, never issue initialize a second time to that adapter.
  const retryDelays = [30, 60, 120, 240, 400];
  for (let attempts = 0; ; attempts++) {
    const direct = new Session(port);
    try {
      const result = await direct.run(command, p, until);
      if (command === 'probe') result.connect_retries = attempts;
      return result;
    } catch (err) {
      const wait = retryDelays[attempts];
      if (command !== 'probe' || err.errorCode !== 'BRIDGE_UNREACHABLE' ||
          !err.message.includes(' connect ECONNREFUSED ') || !wait ||
          Date.now() + wait >= until) throw err;
    } finally { direct.wire.close(); }
    const signal = abortSignal();
    await delay(retryDelays[attempts], null, { signal }).catch(err => {
      signal?.throwIfAborted();
      throw err;
    });
  }
}

if (import.meta.main && process.argv[2] === '--session') {
  serve(process.argv[3],()=>new Session(Number(process.argv[4])));
}
