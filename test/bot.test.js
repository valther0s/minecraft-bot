import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { parseConfig } from '../src/config.js';
import { Rcon, isUp } from '../src/rcon.js';
import { backupName, selectBackupsToDelete } from '../src/backup.js';
import { createServerController } from '../src/server.js';

// --- config ---
const ENV = {
  DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: 'c', GUILD_ID: '', ADMIN_IDS: '111, 222',
  RCON_PASSWORD: 'pw', SERVER_DIR: 'E:\\minecarft', BACKUP_KEEP: '10',
};

test('config parses admins and flags', () => {
  const c = parseConfig(ENV);
  assert.deepEqual(c.adminIds, ['111', '222']);
  assert.equal(c.rcon.port, 25575);
  assert.ok(c.server.flags.length > 0);
  assert.equal(c.console.seconds, 6);
  assert.equal(c.console.lines, 18);
  assert.equal(c.panel.seconds, 15);
});

test('config names every missing var', () => {
  assert.throws(() => parseConfig({ DISCORD_TOKEN: 'x' }),
    /DISCORD_CLIENT_ID[\s\S]*ADMIN_IDS[\s\S]*RCON_PASSWORD/);
});

// --- rcon ---
function startFake(password = 'secret') {
  const server = net.createServer((sock) => {
    sock.unref?.();
    sock.on('data', (buf) => {
      const id = buf.readInt32LE(4);
      const type = buf.readInt32LE(8);
      const body = buf.subarray(12, buf.length - 2).toString();
      const pkt = (rid, rtype, rbody) => {
        const b = Buffer.from(rbody, 'utf8');
        const out = Buffer.alloc(14 + b.length);
        out.writeInt32LE(10 + b.length, 0);
        out.writeInt32LE(rid, 4);
        out.writeInt32LE(rtype, 8);
        b.copy(out, 12);
        return out;
      };
      if (type === 3) sock.write(pkt(body === password ? id : -1, 0, ''));
      else sock.write(pkt(id, 0, 'ok:' + body));
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => {
    server.unref?.();
    res({ server, port: server.address().port });
  }));}

test('rcon auth + command round trip', async () => {
  const { server, port } = await startFake();
  const c = new Rcon({ host: '127.0.0.1', port, password: 'secret' });
  await c.connect();
  assert.equal(await c.send('list'), 'ok:list');
  c.close();
  server.close();
});

test('rcon wrong password rejects', async () => {
  const { server, port } = await startFake();
  const c = new Rcon({ host: '127.0.0.1', port, password: 'nope' });
  await assert.rejects(() => c.connect(), /auth failed/);
  server.close();
});

test('isUp false when nothing listens', async () => {
  assert.equal(await isUp({ host: '127.0.0.1', port: 1, password: 'x' }), false);
});

// --- backup ---
test('backupName formats timestamp', () => {
  const d = new Date(2026, 11, 12, 6, 5, 9);
  assert.match(backupName(d), /^world-\d{8}-\d{6}\.zip$/);
});

test('selectBackupsToDelete keeps newest N', () => {
  const names = ['world-20260101-000000.zip', 'world-20260102-000000.zip', 'world-20260103-000000.zip'];
  assert.deepEqual(selectBackupsToDelete(names, 2), ['world-20260101-000000.zip']);
  assert.deepEqual(selectBackupsToDelete(names, 5), []);
});

// --- server lifecycle ---
function rconSequence({ failProbe = true } = {}) {
  let n = 0;
  return () => {
    n += 1;
    return {
      connect: async () => { if (failProbe && n === 1) throw new Error('down'); },
      send: async (c) => 'ok:' + c,
      close: async () => {},
    };
  };
}

const baseConfig = {
  rcon: { host: '127.0.0.1', port: 25575, password: 'pw' },
  server: { dir: 'X', javaPath: 'java', jar: 'j.jar', minHeap: '1G', maxHeap: '1G', flags: ['-jar'] },
};

test('start spawns once and reaches RUNNING; second start does not respawn', async () => {
  let spawns = 0;
  const child = { pid: 1, on() {}, kill() {} };
  const c = createServerController({
    config: baseConfig,
    rconFactory: rconSequence(),
    spawnFn: () => { spawns += 1; return child; },
    logger: { info() {}, error() {} },
    now: () => 0,
  });
  assert.equal((await c.start()).started, true);
  assert.equal(c.state, 'RUNNING');
  assert.equal((await c.start()).alreadyRunning, true);
  assert.equal(spawns, 1);
});

test('failed spawn leaves state STOPPED', async () => {
  const c = createServerController({
    config: baseConfig,
    rconFactory: rconSequence(),
    spawnFn: () => { throw new Error('boom'); },
    logger: { info() {}, error() {} },
  });
  await assert.rejects(() => c.start(), /boom/);
  assert.equal(c.state, 'STOPPED');
});

test('stop on an attached server waits for the RCON close', async () => {
  let waited = false;
  const c = createServerController({
    config: baseConfig,
    rconFactory: () => ({
      connect: async () => {},
      send: async () => 'ok',
      waitClose: async () => { waited = true; },
      close() {},
    }),
    logger: { info() {}, error() {} },
  });
  assert.equal((await c.start()).alreadyRunning, true);
  await c.stop();
  assert.equal(waited, true);
  assert.equal(c.state, 'STOPPED');
});

test('runCommand rejects when not running', async () => {
  const c = createServerController({ config: baseConfig, rconFactory: rconSequence(), logger: { error() {} } });
  await assert.rejects(() => c.runCommand('list'), /not running/i);
});

// --- permissions ---
test('permission levels and public read-only', async () => {
  const { levelOf, can } = await import('../src/permissions.js');
  const config = {
    roles: {
      ownerIds: ['100'],
      adminRoles: ['200'], moderatorRoles: ['300'], viewerRoles: ['400'],
    },
  };
  const member = (...ids) => ({ roles: { cache: new Map(ids.map((id) => [id, {}])) } });
  assert.equal(levelOf(member('200'), '999', config), 'admin');
  assert.equal(levelOf(member('300'), '999', config), 'moderator');
  assert.equal(levelOf(member('400'), '999', config), 'viewer');
  assert.equal(levelOf(member(), '100', config), 'owner');
  assert.equal(levelOf(member(), '999', config), 'none');

  assert.equal(can('none', 'public', config), true);
  assert.equal(can('viewer', 'moderator', config), false);
  assert.equal(can('admin', 'moderator', config), true);
  assert.equal(can('moderator', 'admin', config), false);
  assert.equal(can('owner', 'admin', config), true);
});

test('read-only is public when no roles configured', async () => {
  const { can } = await import('../src/permissions.js');
  const config = { roles: { ownerIds: ['1'], adminRoles: [], moderatorRoles: [], viewerRoles: [] } };
  assert.equal(can('none', 'viewer', config), true);
  assert.equal(can('none', 'admin', config), false);
});

// --- crash detection ---
test('unexpected exit emits crashed and stops; intentional is not a crash', async () => {
  let handler;
  const events = [];
  const c = createServerController({
    config: { ...baseConfig, automation: { crashMaxRetries: 5 } },
    rconFactory: rconSequence(),
    spawnFn: () => ({ pid: 1, on(ev, cb) { if (ev === 'exit') handler = cb; }, kill() {} }),
    logger: { error() {} },
    onEvent: (type, data) => events.push([type, data]),
  });
  await c.start();
  handler(7);
  assert.equal(c.state, 'STOPPED');
  assert.equal(events.at(-1)[0], 'crashed');
  assert.equal(events.at(-1)[1].retry, 1);
});

test('crash limit stops auto-restart', async () => {
  let handler;
  const events = [];
  const flaky = () => {
    let n = 0;
    return () => ({
      connect: async () => { n += 1; if (n % 2 === 1) throw new Error('down'); },
      send: async () => '', close() {},
    });
  };
  const c = createServerController({
    config: { ...baseConfig, automation: { crashMaxRetries: 1 } },
    rconFactory: flaky(),
    spawnFn: () => ({ pid: 1, on(ev, cb) { if (ev === 'exit') handler = cb; }, kill() {} }),
    logger: { error() {} },
    onEvent: (type) => events.push(type),
  });
  await c.start();
  handler(1);
  assert.equal(events.at(-1), 'crashed');
  await c.start('auto');
  handler(1);
  assert.equal(events.at(-1), 'crash-limit');
});

// --- metrics parsing ---
test('metrics parse TPS/MSPT without grabbing digits from labels', async () => {
  const { readTps, readMspt } = await import('../src/metrics.js');
  const controller = {
    runCommand: async (cmd) => (cmd === 'tps'
      ? '§6TPS from last 1m, 5m, 15m: §a19.9§r, §a20.0§r, §a20.1\n'
      : '§6Server tick times §e(§7avg§e/§7min§e/§7max§e)§6 from last 5s§7,§6 10s§7,§6 1m§e:\n§6◴ §a1.5§7/§a0.6§7/§a18.1§e, §a1.5§7/§a0.6§7/§a18.1§e'),
  };
  assert.deepEqual((await readTps(controller)).value, { m1: 19.9, m5: 20, m15: 20.1 });
  assert.deepEqual((await readMspt(controller)).value, { avg: 1.5, min: 0.6, max: 18.1 });
});

// --- command definitions ---
test('buildCommandData has unique names and the requested feature set', async () => {
  const { buildCommandData } = await import('../src/commands.js');
  const data = buildCommandData();
  const names = data.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
  for (const want of ['start', 'stop', 'restart', 'players', 'say', 'whitelist', 'restore',
    'performance', 'tps', 'memory', 'cpu', 'disk', 'ping', 'backup', 'backups', 'logs', 'help']) {
    assert.ok(names.includes(want), 'missing ' + want);
  }
});

// --- ui ---
test('ui embed omits an empty description', async () => {
  const { createUi } = await import('../src/ui.js');
  const ui = createUi();
  assert.equal(ui.embed('T', '', 0x5865f2).toJSON().description, undefined);
  assert.equal(ui.embed('T', 'x', 0x5865f2).toJSON().description, 'x');
});

// --- rcon serialization ---
test('rcon serializes concurrent commands on one connection', async () => {
  let inflight = 0;
  let max = 0;
  const pkt = (id, body) => {
    const b = Buffer.from(body, 'utf8');
    const out = Buffer.alloc(14 + b.length);
    out.writeInt32LE(10 + b.length, 0);
    out.writeInt32LE(id, 4);
    out.writeInt32LE(0, 8);
    b.copy(out, 12);
    return out;
  };
  const server = net.createServer((sock) => {
    sock.unref?.();
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4) {
        const len = buf.readInt32LE(0);
        if (buf.length < 4 + len) break;
        const id = buf.readInt32LE(4);
        const type = buf.readInt32LE(8);
        const body = buf.subarray(12, 4 + len - 2).toString();
        buf = buf.subarray(4 + len);
        inflight += 1;
        max = Math.max(max, inflight);
        setTimeout(() => {
          inflight -= 1;
          sock.write(pkt(type === 3 ? (body === 'pw' ? id : -1) : id, type === 3 ? '' : 'ok:' + body));
        }, 30);
      }
    });
  });
  const port = await new Promise((res) => server.listen(0, '127.0.0.1', () => {
    server.unref?.();
    res(server.address().port);
  }));

  const c = new Rcon({ host: '127.0.0.1', port, password: 'pw' });
  await c.connect();
  const out = await Promise.all([c.send('a'), c.send('b'), c.send('c')]);
  assert.deepEqual(out, ['ok:a', 'ok:b', 'ok:c']);
  assert.equal(max, 1, 'only one command may be in flight at a time');
  c.close();
  server.close();
});

// --- console panel ---
test('console ring keeps only the newest lines', async () => {
  const { createRing } = await import('../src/logwatch.js');
  const ring = createRing(3);
  ring.seed(['a', 'b', 'c', 'd']);
  assert.deepEqual(ring.tail(10), ['b', 'c', 'd']);
  ring.push('');
  assert.equal(ring.length, 3);
});

test('console embed strips color codes, shows recent lines and fits', async () => {
  const { consoleEmbed } = await import('../src/console.js');
  const lines = ['old ' + 'x'.repeat(300), '§aSteve joined the game', '§cERROR something'];
  const e = consoleEmbed(lines, { running: true }).toJSON();
  assert.equal(e.color, 0x57f287);
  assert.ok(e.description.includes('Steve joined the game'));
  assert.ok(!e.description.includes('§'));
  assert.ok(e.description.length <= 1910);

  const off = consoleEmbed([], { running: false }).toJSON();
  assert.ok(off.description.includes('No console output'));
  assert.equal(off.color, 0x99aab5);
});

test('console panel posts once, edits in place, and reposts if deleted', async () => {
  const { createConsolePanel } = await import('../src/console.js');
  const { createRing } = await import('../src/logwatch.js');
  const store = {};
  const ring = createRing(10);
  ring.push('one');
  let sent = 0;
  let edited = 0;
  let gone = false;
  const message = { edit: async () => { edited += 1; } };
  const channel = {
    isTextBased: () => true,
    messages: { fetch: async () => { if (gone) throw new Error('unknown message'); return message; } },
    send: async () => { sent += 1; return { id: 'm' + sent }; },
  };
  const panel = createConsolePanel({
    client: { channels: { fetch: async () => channel } },
    config: { channels: { console: '1' }, console: { seconds: 5, lines: 5 } },
    controller: { isRunning: () => true },
    state: { get: (k, d) => store[k] ?? d, set: (k, v) => { store[k] = v; } },
    ring,
    logger: { error() {} },
  });

  await panel.refresh();
  assert.equal(sent, 1);
  assert.equal(store.consoleMessageId, 'm1');

  await panel.refresh();
  assert.equal(edited, 0, 'identical content should not edit');

  ring.push('two');
  await panel.refresh();
  assert.equal(edited, 1);

  gone = true;
  ring.push('three');
  await panel.refresh();
  assert.equal(sent, 2, 'deleted message should be reposted');
  assert.equal(store.consoleMessageId, 'm2');
});

test('console panel edits when new lines arrive', async () => {
  const { createConsolePanel } = await import('../src/console.js');
  const { createRing } = await import('../src/logwatch.js');
  let edited = 0;
  const store = { consoleMessageId: 'm1' };
  const ring = createRing(10);
  ring.push('one');
  const panel = createConsolePanel({
    client: { channels: { fetch: async () => ({
      isTextBased: () => true,
      messages: { fetch: async () => ({ edit: async () => { edited += 1; } }) },
      send: async () => ({ id: 'x' }),
    }) } },
    config: { channels: { console: '1' }, console: { seconds: 5, lines: 5 } },
    controller: { isRunning: () => true },
    state: { get: (k, d) => store[k] ?? d, set: (k, v) => { store[k] = v; } },
    ring,
    logger: { error() {} },
  });
  await panel.refresh();
  assert.equal(edited, 1);
  ring.push('two');
  await panel.refresh();
  assert.equal(edited, 2);
});

// --- server panel ---
test('server panel embed shows status, players and metrics', async () => {
  const { buildPanelEmbed } = await import('../src/panel.js');
  const e = buildPanelEmbed({
    running: true, playerCount: 2, players: ['Steve', 'Alex'],
    tps: { ok: true, value: { m1: 20, m5: 20, m15: 20 } },
    mspt: { ok: true, value: { avg: 1.2, min: 0.5, max: 5 } },
    rss: { ok: true, value: { bytes: 2e9 } },
    disk: { ok: true, value: { free: 50e9 } },
    mem: { used: 8e9, total: 16e9 },
    lastBackup: '20260101-000000',
    port: 25565,
    uptimeMs: 2 * 3600e3 + 5 * 60e3,
  }).toJSON();
  const field = (n) => e.fields.find((f) => f.name === n).value;
  assert.equal(field('Players'), '2 online');
  assert.equal(field('Online'), 'Steve, Alex');
  assert.match(field('Status'), /2h 5m/);
  assert.equal(e.color, 0x57f287);

  const off = buildPanelEmbed({ running: false, playerCount: null, port: 25565 }).toJSON();
  assert.equal(off.color, 0xed4245);
  assert.equal(off.fields.find((f) => f.name === 'Online').value, 'Server offline');
});

test('panel buttons disable impossible actions', async () => {
  const { panelRows } = await import('../src/panel.js');
  const flat = (running) => panelRows(running)
    .flatMap((r) => r.toJSON().components)
    .reduce((m, c) => ({ ...m, [c.custom_id]: c.disabled }), {});
  const on = flat(true);
  assert.equal(on['panel:start'], true);
  assert.equal(on['panel:stop'], false);
  const off = flat(false);
  assert.equal(off['panel:start'], false);
  assert.equal(off['panel:stop'], true);
});

test('server panel edits one message and enforces admin buttons', async () => {
  const { createServerPanel } = await import('../src/panel.js');
  const metrics = {
    readTps: async () => ({ ok: true, value: { m1: 20, m5: 20, m15: 20 } }),
    readMspt: async () => ({ ok: true, value: { avg: 1, min: 0.5, max: 4 } }),
    readJavaRss: async () => ({ ok: true, value: { bytes: 2e9, procs: 1 } }),
    readDisk: async () => ({ ok: true, value: { free: 50e9, used: 10e9, total: 60e9 } }),
    readSystemMemory: () => ({ ok: true, value: { used: 8e9, total: 16e9 } }),
    readCpuPercent: async () => ({ ok: true, value: 5 }),
  };
  const services = {
    metrics,
    players: { onlinePlayers: async () => ({ ok: true, value: ['Steve'] }) },
    backup: { listBackups: async () => [{ id: '20260101-000000', bytes: 1048576, kind: 'manual' }] },
  };
  const store = {};
  const state = { get: (k, d) => store[k] ?? d, set: (k, v) => { store[k] = v; } };
  let sent = 0;
  let edited = null;
  const channel = {
    isTextBased: () => true,
    messages: { fetch: async () => ({ edit: async (p) => { edited = p; } }) },
    send: async () => { sent += 1; return { id: 'm1' }; },
  };
  const confirms = [];
  const config = {
    channels: { panel: '1' },
    panel: { seconds: 15 },
    server: { dir: 'X', port: 25565 },
    backup: { dir: 'B' },
    roles: { ownerIds: ['owner'], adminRoles: ['admin-role'], moderatorRoles: [], viewerRoles: [] },
  };
  const panel = createServerPanel({
    client: { channels: { fetch: async () => channel } },
    config,
    controller: {
      isRunning: () => true, getUptimeMs: () => 60000,
      start: async () => ({ started: true }), stop: async () => {}, restart: async () => {},
    },
    state,
    services,
    ui: { embed: () => null, paginate: async () => {}, confirm: async (i, o) => { confirms.push(o); } },
    audit: { record: async () => {} },
    logger: { error() {} },
  });

  await panel.refresh();
  assert.equal(sent, 1);
  assert.equal(store.panelMessageId, 'm1');
  await panel.refresh();
  assert.equal(sent, 1, 'must edit the existing message, not spam');
  assert.ok(edited.embeds.length === 1);
  assert.equal(edited.components[1].toJSON().components[0].disabled, true, 'Start disabled while running');

  const member = { roles: { cache: new Map() } };
  const fake = (customId, userId, mem) => {
    const box = { replies: [], deferred: false, replied: false };
    return {
      box, customId, user: { id: userId }, member: mem,
      deferReply: async () => { box.deferred = true; },
      deferUpdate: async () => { box.deferred = true; },
      editReply: async (p) => { box.replies.push(p); box.replied = true; },
      followUp: async (p) => { box.replies.push(p); },
      reply: async (p) => { box.replies.push(p); box.replied = true; },
      update: async () => {},
    };
  };

  const denied = fake('panel:stop', 'nobody', member);
  assert.equal(await panel.handleButton(denied), true);
  assert.equal(confirms.length, 0);
  assert.equal(denied.box.deferred, true, 'must acknowledge before slow work');
  assert.match(denied.box.replies[0].content, /permission/i);

  const owner = fake('panel:stop', 'owner', null);
  assert.equal(await panel.handleButton(owner), true);
  assert.equal(confirms.length, 1);
});

test('ui.confirm edits an already-deferred interaction', async () => {
  const { createUi } = await import('../src/ui.js');
  const ui = createUi();
  const edits = [];
  const interaction = {
    user: { id: 'u' },
    deferred: true,
    editReply: async (p) => { edits.push(p); },
    reply: async () => { throw new Error('must not reply after defer'); },
  };
  await ui.confirm(interaction, { title: 'Stop', body: 'Sure?', onConfirm: async () => 'ok' });
  assert.equal(edits.length, 1);
  assert.equal(edits[0].components.length, 1);
});

// --- backups (real tar, temp dirs only) ---
test('backup create / verify / list / restore never touches the real world', async () => {
  const os = await import('node:os');
  const fsp = await import('node:fs/promises');
  const path = await import('node:path');
  const backup = await import('../src/backup.js');

  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcbot-'));
  const worldDir = path.join(root, 'world');
  const backupDir = path.join(root, 'backups');
  await fsp.mkdir(path.join(worldDir, 'region'), { recursive: true });
  await fsp.writeFile(path.join(worldDir, 'level.dat'), 'seed-data');
  await fsp.writeFile(path.join(worldDir, 'region', 'r.0.0.mca'), 'chunks');

  const meta = await backup.createBackup({ worldDir, backupDir, keep: 10, rcon: null });
  assert.equal(meta.verified, true);
  assert.ok(meta.bytes > 0);
  assert.match(meta.id, /^\d{8}-\d{6}$/);

  const list = await backup.listBackups(backupDir);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, meta.id);

  const check = await backup.verifyBackup(backupDir, meta.id);
  assert.equal(check.ok, true);

  // Corrupt the live world, then restore.
  await fsp.writeFile(path.join(worldDir, 'level.dat'), 'corrupted');
  const r = await backup.restoreBackup({ worldDir, backupDir, id: meta.id, keep: 10 });
  assert.equal(r.ok, true);
  assert.equal(await fsp.readFile(path.join(worldDir, 'level.dat'), 'utf8'), 'seed-data');
  // A safety backup of the corrupted world was taken, and the old world moved aside.
  const after = await backup.listBackups(backupDir);
  assert.ok(after.some((b) => b.kind === 'safety'));
  assert.ok(r.value.worldAside.includes('.pre-restore-'));

  await fsp.rm(root, { recursive: true, force: true });
});

test('restore rejects a missing backup id', async () => {
  const os = await import('node:os');
  const fsp = await import('node:fs/promises');
  const path = await import('node:path');
  const backup = await import('../src/backup.js');
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mcbot-'));
  const r = await backup.restoreBackup({ worldDir: path.join(root, 'w'), backupDir: path.join(root, 'b'), id: '20260101-000000' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /not found/);
  await fsp.rm(root, { recursive: true, force: true });
});
