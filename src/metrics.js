import os from 'node:os';
import net from 'node:net';
import { statfs } from 'node:fs/promises';
import { execFile } from 'node:child_process';

// Each metric returns { ok: true, value } or { ok: false, reason } so callers
// can clearly distinguish a real measurement from an unavailable one.

const stripColors = (s) => String(s).replace(/\u00a7./g, '');

export async function readTps(controller) {
  try {
    const out = stripColors(await controller.runCommand('tps'));
    const m = out.match(/:\s*([\d.]+)[^\d]+([\d.]+)[^\d]+([\d.]+)/);
    if (!m) return { ok: false, reason: 'Could not parse tps output' };
    return { ok: true, value: { m1: +m[1], m5: +m[2], m15: +m[3] } };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function readMspt(controller) {
  try {
    const out = stripColors(await controller.runCommand('mspt'));
    const m = out.match(/([\d.]+)\/([\d.]+)\/([\d.]+)/);
    if (!m) return { ok: false, reason: 'Could not parse mspt output' };
    return { ok: true, value: { avg: +m[1], min: +m[2], max: +m[3] } };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function readPing(host, port) {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    const sock = net.connect(port, host);
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.setTimeout(3000);
    sock.once('connect', () => done({ ok: true, value: Number(process.hrtime.bigint() - start) / 1e6 }));
    sock.once('error', (e) => done({ ok: false, reason: e.message }));
    sock.once('timeout', () => done({ ok: false, reason: 'timeout' }));
  });
}

export async function readDisk(dir) {
  try {
    const s = await statfs(dir);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { ok: true, value: { total, free, used: total - free } };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export function readSystemMemory() {
  const total = os.totalmem();
  const free = os.freemem();
  return { ok: true, value: { total, free, used: total - free } };
}

export async function readCpuPercent(sampleMs = 250) {
  const snap = () => os.cpus().map((c) => c.times);
  const a = snap();
  await new Promise((r) => setTimeout(r, sampleMs));
  const b = snap();
  let idle = 0;
  let total = 0;
  for (let i = 0; i < a.length; i++) {
    const la = Object.values(a[i]).reduce((x, y) => x + y, 0);
    const lb = Object.values(b[i]).reduce((x, y) => x + y, 0);
    total += lb - la;
    idle += b[i].idle - a[i].idle;
  }
  if (total <= 0) return { ok: false, reason: 'no cpu sample' };
  return { ok: true, value: (1 - idle / total) * 100 };
}

// Java process RSS via tasklist (Windows). Real measurement, not an estimate.
export function readJavaRss() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', 'IMAGENAME eq java.exe', '/FO', 'CSV', '/NH'], (err, stdout) => {
      if (err) return resolve({ ok: false, reason: err.message });
      let bytes = 0;
      let procs = 0;
      for (const line of stdout.split(/\r?\n/)) {
        const cols = line.split('","').map((c) => c.replace(/^"|"$/g, ''));
        if (cols.length < 5) continue;
        const kb = Number(cols[4].replace(/[^\d]/g, ''));
        if (Number.isFinite(kb)) { bytes += kb * 1024; procs++; }
      }
      resolve(procs ? { ok: true, value: { bytes, procs } } : { ok: false, reason: 'no java process' });
    });
  });
}

export function unavailableEntities() {
  return { ok: false, reason: 'Paper exposes no RCON-readable entity count — install a stats plugin' };
}

export function unavailableChunks() {
  return { ok: false, reason: 'Paper exposes no RCON-readable chunk count — install a stats plugin' };
}
