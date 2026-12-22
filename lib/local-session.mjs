import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';
import {tmpdir,userInfo} from 'node:os';
import {createHash} from 'node:crypto';
import {protocolError} from './protocol-socket.mjs';
import {abortSignal} from './requests.mjs';

const timedOut=()=>protocolError('Session command deadline exceeded','TIMEOUT');
export function pipeName(project, port) {
  const id = createHash('sha256').update(JSON.stringify([
    userInfo().username, process.platform==='win32'?path.resolve(project).toLowerCase():path.resolve(project), port
  ])).digest('hex').slice(0, 32);
  if(process.platform!=='win32'){
    const dir=path.join(tmpdir(),'godot-pipeline-'+process.getuid());
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const stat=fs.lstatSync(dir);
    if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077))throw protocolError('Invalid local session directory');
    return path.join(dir,id+'.sock');
  }
  return '\\\\.\\pipe\\godot-pipeline-' + id;
}

export function serve(pipe, create) {
  let session, queue = Promise.resolve(), idle;
  let closing=false;
  const shutdown=async()=>{
    if(closing)return;
    closing=true;
    clearTimeout(idle);
    if(server.listening)server.close();
    if(session?.close)await session.close().catch(()=>{});
    else session?.wire.close();
  };
  const reset = () => {
    clearTimeout(idle);
    idle = setTimeout(shutdown,20*60_000);
  };
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let body = '';
    socket.on('data', chunk => {
      body += chunk;
      if (body.length > 1_048_576) return socket.destroy();
      if (!body.includes('\n')) return;
      socket.removeAllListeners('data');
      socket.setTimeout(0);
      queue = queue.then(async () => {
        if (socket.destroyed) return;
        clearTimeout(idle);
        try {
          const { command, p, until } = JSON.parse(body);
          if (!Number.isSafeInteger(until) || Date.now() >= until) throw timedOut();
          if (!session) {
            session = create();
            session.wire.socket.once('close',shutdown);
          }
          const result = await session.run(command, p, until);
          if(command==='disconnect'||command==='shutdown')await shutdown();
          socket.end(JSON.stringify({ result: { ...result, session_pid: process.pid } }) + '\n');
        } catch (err) {
          if(session?.broken)await shutdown();
          socket.end(JSON.stringify({ message: err.message, errorCode: err.errorCode ?? 'ENGINE_ERROR',details:err.details }) + '\n');
        } finally {
          if (server.listening) reset();
        }
      });
    });
  });
  server.once('error', () => { clearTimeout(idle); session?.wire.close(); });
  server.listen(pipe, reset);
}

export function sendLocal(pipe, request, until) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipe);
    const signal=abortSignal();
    const cancel=()=>{reject(signal.reason);socket.destroy();};
    if(signal?.aborted)return cancel();
    signal?.addEventListener('abort',cancel,{once:true});
    const timer = setTimeout(() => { reject(timedOut()); socket.destroy(); }, Math.max(1, until - Date.now()));
    let body = '', connected = false;
    socket.setEncoding('utf8');
    socket.on('connect', () => { connected = true; socket.write(request); });
    socket.on('data', text => { body += text; });
    socket.on('error', err => {
      if (!connected && ['ENOENT', 'ECONNREFUSED'].includes(err.code)) resolve(null);
      else reject(protocolError(err.message));
    });
    socket.on('close', () => {
      signal?.removeEventListener('abort',cancel);
      clearTimeout(timer);
      if (!connected) return;
      try {
        const reply = JSON.parse(body);
        if (reply.errorCode) reject(Object.assign(protocolError(reply.message, reply.errorCode),{details:reply.details}));
        else resolve(reply.result);
      } catch { reject(protocolError('DAP session closed unexpectedly')); }
    });
  });
}

