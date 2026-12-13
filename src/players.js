import { readFile, readdir, stat } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';

const TICKS_PER_SECOND = 20;

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

export async function readUsercache(serverDir) {
  const list = await readJson(path.join(serverDir, 'usercache.json'), []);
  return Array.isArray(list) ? list : [];
}

export function findUser(usercache, name) {
  const lower = String(name || '').toLowerCase();
  return usercache.find((u) => String(u.name).toLowerCase() === lower) || null;
}

function statsFile(serverDir, uuid) {
  return path.join(serverDir, 'world', 'stats', String(uuid).replace(/-/g, '') + '.json');
}

export async function playtimeSeconds(serverDir, uuid) {
  if (!uuid) return null;
  const data = await readJson(statsFile(serverDir, uuid), null);
  if (!data?.stats) return null;
  const s = data.stats;
  const ticks = s['minecraft:play_time'] ?? s['minecraft:play_one_minute'] ?? s['stat.playOneMinute'] ?? null;
  if (ticks == null) return null;
  return Math.floor(ticks / TICKS_PER_SECOND);
}

export async function onlinePlayers(controller) {
  try {
    const out = await controller.runCommand('list');
    const after = out.split(/online:/i)[1] || '';
    return { ok: true, value: after.split(',').map((s) => s.trim()).filter(Boolean) };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export async function playerInfo({ serverDir, controller, name }) {
  const usercache = await readUsercache(serverDir);
  const user = findUser(usercache, name);
  const online = await onlinePlayers(controller);
  const whitelist = await readJson(path.join(serverDir, 'whitelist.json'), []);
  const ops = await readJson(path.join(serverDir, 'ops.json'), []);
  const bans = await readJson(path.join(serverDir, 'banned-players.json'), []);

  const uuid = user?.uuid || null;
  const lower = String(name).toLowerCase();
  const inList = (arr) => arr.some((e) => String(e.name).toLowerCase() === lower);

  return {
    name: user?.name || name,
    uuid,
    known: Boolean(user),
    online: online.ok ? online.value.some((p) => p.toLowerCase() === lower) : null,
    onlineError: online.ok ? null : online.reason,
    playtimeSeconds: await playtimeSeconds(serverDir, uuid),
    whitelisted: inList(whitelist),
    op: inList(ops),
    banned: inList(bans),
  };
}

export async function topPlayers({ serverDir, limit = 10 }) {
  const usercache = await readUsercache(serverDir);
  const rows = [];
  for (const u of usercache) {
    const secs = await playtimeSeconds(serverDir, u.uuid);
    if (secs != null) rows.push({ name: u.name, seconds: secs });
  }
  rows.sort((a, b) => b.seconds - a.seconds);
  return rows.slice(0, limit);
}

// Last join/leave for a player, scanned from recent logs. Honest about limits:
// only what the retained log files still contain.
export async function lastSeen({ serverDir, name }) {
  const logsDir = path.join(serverDir, 'logs');
  let files;
  try { files = await readdir(logsDir); } catch { return { ok: false, reason: 'no logs dir' }; }
  const entries = await Promise.all(files
    .filter((f) => f === 'latest.log' || f.endsWith('.log') || f.endsWith('.log.gz'))
    .map(async (f) => ({ f, mtime: (await stat(path.join(logsDir, f))).mtimeMs })));
  entries.sort((a, b) => b.mtime - a.mtime);

  const lower = String(name).toLowerCase();
  for (const { f, mtime } of entries) {
    const full = path.join(logsDir, f);
    let text;
    try {
      const buf = await readFile(full);
      text = f.endsWith('.gz') ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
    } catch { continue; }
    const lines = text.replace(/\r/g, '').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      const m = line.match(/\[(\d{2}:\d{2}:\d{2})\].*: (.+) (joined|left) the game/);
      if (m && m[2].toLowerCase() === lower) {
        const when = new Date(mtime);
        const [h, mi, s] = m[1].split(':');
        when.setHours(+h, +mi, +s, 0);
        return { ok: true, value: { event: m[3], at: when.toISOString(), source: f } };
      }
    }
  }
  return { ok: false, reason: 'no join/leave found in retained logs' };
}

export function formatDuration(seconds) {
  if (seconds == null) return null;
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(' ');
}
