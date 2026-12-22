import net from 'node:net';

export const protocolError = (message, errorCode = 'ENGINE_ERROR') =>
  Object.assign(new Error(message), { errorCode });

// LSP and DAP share a byte-oriented envelope. Parse complete frames before
// decoding UTF-8, including when a chunk splits a non-ASCII file name.
export class ProtocolSocket {
  #buffer = Buffer.alloc(0);
  #waiters = new Set();
  #failure;
  #offset = 0;
  #length = 0;

  constructor(port, name) {
    this.adapter=name;
    this.emptyFrames=0;
    if(typeof port==='object'){
      this.address=name+' stdio';
      this.child=port;
      this.socket=port.stdout;
      this.output=port.stdin;
      port.on('error',err=>this.#fail(protocolError(name+' '+err.message,'BRIDGE_UNREACHABLE')));
      port.stdin.on('error',err=>this.#fail(protocolError(name+' stdin: '+err.message,'BRIDGE_UNREACHABLE')));
    }else{
    this.address = name + ' 127.0.0.1:' + port;
    this.socket = net.connect({ host: '127.0.0.1', port });
    this.socket.setNoDelay(true);
    this.output=this.socket;
    }
    this.socket.on('data', data => {
      try { this.#read(data); }
      catch (err) {
        const hint=this.adapter==='DAP'&&this.#buffer.some(v=>v>=128)?' (Godot 4.4 can truncate UTF-8 replies. Use project.debug_alias before launching or upgrade to 4.5+.)':'';
        this.#fail(protocolError(this.address + ' invalid frame: ' + err.message+hint));
      }
    });
    this.socket.on('error', err =>
      this.#fail(protocolError(this.address + ' ' + err.message, 'BRIDGE_UNREACHABLE')));
    this.socket.on('close', () =>
      this.#fail(protocolError(this.address + ' closed', 'BRIDGE_UNREACHABLE')));
  }

  #fail(err) {
    this.#failure ??= err;
    this.close();
    for (const waiter of this.#waiters) waiter.reject(this.#failure);
  }

  #read(data) {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, data]) : data;
    for (;;) {
      if (!this.#offset) {
        const end = this.#buffer.indexOf('\r\n\r\n');
        if (end < 0 && this.#buffer.length <= 8192) return;
        if (end < 0 || end > 8192) throw Error('oversized header');
        const header = this.#buffer.toString('ascii', 0, end);
        const match = /^Content-Length:\s*(\d+)\s*$/im.exec(header);
        this.#length = Number(match?.[1]);
        if (!(this.#length > 0 && this.#length <= 67108864)) throw Error('invalid Content-Length');
        this.#offset = end + 4;
      }
      const next = this.#offset + this.#length;
      if (this.#buffer.length < next) return;
      const msg = JSON.parse(this.#buffer.toString('utf8', this.#offset, next));
      this.#buffer = this.#buffer.subarray(next);
      this.#offset = 0;
      // OmniSharp can emit an unsolicited framed JSON null during startup.
      // It has no request ID. Skip only this adapter's noise, never resolve
      // a pending request from it, and preserve the original timeout.
      if(msg===null&&this.adapter==='omnisharp'){this.emptyFrames++;continue;}
      if(!msg||typeof msg!=='object'||Array.isArray(msg))throw Error('Expected a protocol object');
      this.onmessage?.(msg);
      for (const waiter of this.#waiters) {
        if (waiter.match(msg)) waiter.resolve(msg);
      }
    }
  }

  send(msg) {
    if (this.#failure) throw this.#failure;
    const body = JSON.stringify(msg);
    this.output.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
  }

  wait(match, until, label) {
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise((resolve, reject) => {
      const finish = fn => value => {
        clearTimeout(timer);
        this.#waiters.delete(waiter);
        fn(value);
      };
      const waiter = { match, resolve: finish(resolve), reject: finish(reject) };
      this.#waiters.add(waiter);
      const timer = setTimeout(() =>
        waiter.reject(protocolError(this.address + ' timed out: ' + label, 'TIMEOUT')),
      Math.max(1, until - Date.now()));
    });
  }

  close() {
    if(this.child) {
      if(!this.output.writableEnded)this.output.end();
      return;
    }
    this.socket.destroy();
  }
}
