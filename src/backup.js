import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const p2 = (n) => String(n).padStart(2, '0');

export function stamp(date = new Date()) {
  return `${date.getFullYear()}${p2(date.getMonth() + 1)}${p2(date.getDate())}` +
    `-${p2(date.getHours())}${p2(date.getMinutes())}${p2(date.getSeconds())}`;
}

export function backupName(date = new Date()) {
  return `world-${stamp(date)}.zip`;
}

export function selectBackupsToDelete(names, keep) {
  const sorted = [...names].sort();
  return sorted.slice(0, Math.max(0, sorted.length - keep));
}

function idOf(file) {
  return path.basename(file).replace(/^world-/, '').replace(/\.zip$/, '');
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 26 }, (err, stdout, stderr) =>
      err ? reject(new Error(`${cmd} failed: ${stderr || err.message}`)) : resolve(stdout));
  });
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (d) => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

async function metaFile(backupDir, id) {
  return path.join(backupDir, `world-${id}.meta.json`);
}

async function listFiles(backupDir) {
  try {
    const files = await readdir(backupDir);
    return files.filter((f) => /^world-.*\.zip$/.test(f));
  } catch {
    return [];
  }
}

// Two backups can be requested in the same second (e.g. safety backup right
// after a manual one). Bump the timestamp until the id is free so we never
// overwrite an archive we might restore.
async function uniqueId(backupDir) {
  let t = Date.now();
  for (let i = 0; i < 120; i++, t += 1000) {
    const id = stamp(new Date(t));
    try { await stat(path.join(backupDir, `world-${id}.zip`)); }
    catch { return id; }
  }
  throw new Error('could not allocate a unique backup id');
}

export async function listBackups(backupDir) {
  const files = await listFiles(backupDir);
  const metas = await Promise.all(files.map(async (f) => {
    try { return JSON.parse(await readFile(await metaFile(backupDir, idOf(f)), 'utf8')); }
    catch { return { id: idOf(f), file: f, created: null, bytes: null, kind: 'unknown' }; }
  }));
  return metas.sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

export async function getBackup(backupDir, id) {
  const list = await listBackups(backupDir);
  return list.find((b) => b.id === id) || null;
}

// Safe snapshot: save-off -> save-all flush -> zip -> save-on, so the world is
// not being written while it is copied. Negative ticks in `keep` disable prune.
export async function createBackup({ worldDir, backupDir, keep = 10, rcon = null, kind = 'manual', note = '' }) {
  await mkdir(backupDir, { recursive: true });
  let saving = false;
  if (rcon) {
    try { await rcon.send('save-off', 10000); await rcon.send('save-all flush', 30000); saving = true; }
    catch { /* server busy; proceed anyway */ }
  }
  try {
    const id = await uniqueId(backupDir);
    const name = `world-${id}.zip`;
    const out = path.join(backupDir, name);
    await run('tar', ['-a', '-c', '-f', out, '--exclude', 'session.lock', '-C', worldDir, '.']);
    const { size } = await stat(out);
    const hash = await sha256(out);
    let verified = true;
    try { await run('tar', ['-t', '-f', out]); } catch { verified = false; }

    const meta = { id, file: name, created: new Date().toISOString(), bytes: size, sha256: hash, kind, note, verified };
    await writeFile(await metaFile(backupDir, id), JSON.stringify(meta, null, 2));

    if (keep >= 0) {
      const files = await listFiles(backupDir);
      for (const f of selectBackupsToDelete(files, keep)) {
        await rm(path.join(backupDir, f), { force: true });
        await rm(await metaFile(backupDir, idOf(f)), { force: true });
      }
    }
    return meta;
  } finally {
    if (saving) { try { await rcon.send('save-on', 5000); } catch { /* ignore */ } }
  }
}

export async function verifyBackup(backupDir, id) {
  const meta = await getBackup(backupDir, id);
  if (!meta) return { ok: false, reason: 'backup not found' };
  const file = path.join(backupDir, meta.file);
  try {
    await stat(file);
    const hash = await sha256(file);
    await run('tar', ['-t', '-f', file]);
    const hashOk = !meta.sha256 || hash === meta.sha256;
    return { ok: hashOk, value: { hashOk, readable: true, hash } };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function deleteBackup(backupDir, id) {
  const meta = await getBackup(backupDir, id);
  if (!meta) return { ok: false, reason: 'backup not found' };
  await rm(path.join(backupDir, meta.file), { force: true });
  await rm(await metaFile(backupDir, id), { force: true });
  return { ok: true, value: meta };
}

// Restore: verify -> stop server -> safety backup of current world -> move the
// current world aside (never overwrite in place) -> extract -> restart.
export async function restoreBackup({ worldDir, backupDir, id, keep = 10, rcon = null, controller = null }) {
  const meta = await getBackup(backupDir, id);
  if (!meta) return { ok: false, reason: 'backup not found' };
  const check = await verifyBackup(backupDir, id);
  if (!check.ok) return { ok: false, reason: 'integrity check failed: ' + (check.reason || 'hash mismatch') };

  const wasRunning = controller ? controller.isRunning() : false;
  if (wasRunning) await controller.stop();

  const safety = await createBackup({ worldDir, backupDir, keep: -1, rcon: null, kind: 'safety', note: `pre-restore ${id}` });

  const aside = `${worldDir}.pre-restore-${stamp()}`;
  await rename(worldDir, aside);
  await mkdir(worldDir, { recursive: true });
  try {
    await run('tar', ['-x', '-f', path.join(backupDir, meta.file), '-C', worldDir]);
  } catch (e) {
    await rm(worldDir, { recursive: true, force: true });
    await rename(aside, worldDir);
    if (wasRunning && controller) await controller.start();
    return { ok: false, reason: 'extract failed: ' + e.message };
  }

  if (wasRunning && controller) await controller.start();
  return { ok: true, value: { restored: id, safetyBackup: safety.id, worldAside: aside } };
}
