// Deterministic loopback DAP tests for late Godot scope tables. No engine
// involved in these fault injections. verify_debug also runs a real editor.
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { dap } from '../lib/dap-client.mjs';

export async function checkDapTiming(project_path) {
  const checks = [];
  const encode = obj => {
    const data = JSON.stringify(obj);
    return 'Content-Length: ' + Buffer.byteLength(data) + '\r\n\r\n' + data;
  };
  let mode, calls, seq = 0, refs;
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) break;
        const len = Number(/Content-Length:\s*(\d+)/i.exec(buf.toString('ascii', 0, end))[1]);
        if (buf.length < end + 4 + len) break;
        const msg = JSON.parse(buf.toString('utf8', end + 4, end + 4 + len));
        buf = buf.subarray(end + 4 + len);
        const command = msg.command;
        calls[command] = (calls[command] || 0) + 1;
        let body = {}, success = true, event;
        if (command === 'threads') body = { threads: [{ id: 1, name: 'Main' }] };
        if (command === 'stackTrace') body = { stackFrames: [{ id: 0, line: 19 }] };
        if (command === 'scopes') body = { scopes: mode === 'empty' ? [] :
          [{ name: 'Locals', variablesReference: 12 }, { name: 'Members', variablesReference: 13 }] };
        if (command === 'variables') {
          refs.push(msg.arguments.variablesReference);
          if (mode === 'delay' && refs.length > 2 || mode === 'newStop') {
            body = { variables: [{ name: '速度', value: refs.at(-1) === 12 ? '2.8' : '1.5' }] };
          } else success = false;
          if (mode === 'resumed') event = 'continued';
          if (mode === 'newStop') event = 'stopped';
          if (mode === 'dead') event = 'terminated';
        }
        if (command === 'evaluate' || command === 'next') success = false;
        if (!success) body = { error: { id: mode === 'unsupported' ? 123 : 0, format: 'Test error' } };
        let data = encode({ seq: ++seq, command, request_seq: msg.seq, type: 'response', success, body });
        if (event) data += encode({ seq: ++seq, type: 'event', event, body: { threadId: 1 } });
        socket.write(data);
      }
    });
  });
  const listen = async port => {
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  };
  const reset = kind => { mode = kind; refs = []; calls = {}; };
  const port = await listen(0);
  const call = (op = 'vars', timeout = 3500) => dap(op, { port, project_path, timeout, expr: 'value', mode: 'over' });
  try {
    reset('delay');
    const result = await call();
    assert.equal(result.read_retries, 2);
    assert.deepEqual(refs, [12, 12, 12, 13]);
    assert.equal(calls.scopes, 1);
    assert.deepEqual(result.scopes.map(s => s.variables[0].value), ['2.8', '1.5']);
    checks.push('late variables recovered on the original scope references, single scopes request');
    for (const kind of ['resumed', 'newStop', 'dead']) {
      reset(kind);
      await assert.rejects(call(), /paused frame changed/);
      assert.deepEqual(refs, [12]);
      checks.push('aborted the entire read on ' + kind);
    }
    reset('empty');
    await assert.rejects(call(), /No scopes/);
    assert.equal(refs.length, 0);
    checks.push('no empty success on lost scopes');
    reset('unsupported');
    await assert.rejects(call(), /"id":123/);
    assert.equal(calls.variables, 1);
    checks.push('other adapter errors propagate without retry');
    reset('permanent');
    await assert.rejects(call(), /"id":0/);
    assert.equal(calls.variables, 8);
    assert.equal(calls.scopes, 1);
    checks.push('persistent unknown error surfaces after bounded retry');
    reset('deadline');
    await assert.rejects(call('vars', 80), e => e.errorCode === 'TIMEOUT' || e.dapId === 0);
    assert((calls.variables || 0) < 8);
    checks.push('original deadline limits backoff');
    for (const [op, cmd] of [['step', 'next'], ['eval', 'evaluate']]) {
      reset(op);
      await assert.rejects(call(op), /"id":0/);
      assert.equal(calls[cmd], 1);
      checks.push(cmd + ' sent only once');
    }
    reset('delayed bind');
    await new Promise(resolve => server.close(resolve));
    const [probe] = await Promise.all([call('probe'), delay(90).then(() => listen(port))]);
    assert(probe.initialized && probe.threads[0].id === 1);
    assert.equal(calls.initialize, 1);
    assert(probe.connect_retries > 0 && probe.connect_retries <= 5);
    checks.push('rejected connection retried before one initialize');
    return checks;
  } finally {
    if (server.listening) server.close();
  }
}
