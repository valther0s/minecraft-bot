import net from 'node:net';

const AUTH = 3;
const COMMAND = 2;

function packet(id, type, body) {
  const b = Buffer.from(body, 'utf8');
  const out = Buffer.alloc(14 + b.length);
  out.writeInt32LE(10 + b.length, 0);
  out.writeInt32LE(id, 4);
  out.writeInt32LE(type, 8);
  b.copy(out, 12);
  return out;
}

// Minimal Source RCON client. shortcut: assumes one reply packet per command;
// servers that split long replies would need multi-packet reassembly.
export class Rcon {
  constructor({ host, port, password }) {
    this.opts = { host, port, password };
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.nextId = 1;
    // One command in flight per connection. Paper answers RCON serially per
    // socket, and parallel panel/command calls otherwise race and time out.
    this.chain = Promise.resolve();
  }

  connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const sock = net.connect(this.opts.port, this.opts.host);
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('RCON connect timeout')); }, timeoutMs);
      sock.once('error', (e) => { clearTimeout(timer); reject(e); });
      sock.once('connect', () => {
        clearTimeout(timer);
        this.sock = sock;
        sock.on('data', (d) => this.#onData(d));
        sock.on('close', () => {
          for (const [, p] of this.pending) p.reject(new Error('RCON closed'));
          this.pending.clear();
        });
        this.#request(AUTH, this.opts.password).then(() => resolve(), reject);
      });
    });
  }

  send(command, timeoutMs = 10000) {
    return this.#request(COMMAND, command, timeoutMs);
  }

  close() {
    this.sock?.end();
    this.sock = null;
  }

  // Resolves when the server closes the connection (or after timeout), so a
  // stop on an attached server can wait for shutdown before reporting done.
  waitClose(timeoutMs = 60000) {
    const sock = this.sock;
    if (!sock || sock.destroyed) return Promise.resolve();
    this.sock = null;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      sock.once('close', () => { clearTimeout(timer); resolve(); });
      sock.once('error', () => { clearTimeout(timer); resolve(); });
    });
  }

  #request(type, body, timeoutMs = 5000) {
    const run = () => this.#sendNow(type, body, timeoutMs);
    const result = this.chain.then(run, run);
    this.chain = result.then(() => {}, () => {});
    return result;
  }

  #sendNow(type, body, timeoutMs) {
    if (!this.sock) return Promise.reject(new Error('RCON not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('RCON timeout'));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.sock.write(packet(id, type, body));
    });
  }

  #onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0);
      if (this.buf.length < 4 + len) break;
      const id = this.buf.readInt32LE(4);
      const body = this.buf.subarray(12, 4 + len - 2).toString('utf8');
      this.buf = this.buf.subarray(4 + len);
      if (id === -1) {
        const err = new Error('RCON auth failed');
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
      } else if (this.pending.has(id)) {
        const p = this.pending.get(id);
        this.pending.delete(id);
        p.resolve(body);
      }
    }
  }
}

export async function isUp(options) {
  const c = new Rcon(options);
  try {
    await c.connect(1500);
    await c.send('list', 1500);
    return true;
  } catch {
    return false;
  } finally {
    c.close();
  }
}
