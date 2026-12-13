import path from 'node:path';
import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { levelOf, can } from './permissions.js';
import { tailLines, logPatterns } from './logwatch.js';
import { formatDuration } from './players.js';

const PLAYER = /^[A-Za-z0-9_]{1,16}$/;
const BACKUP_ID = /^[0-9]{8}-[0-9]{6}$/;

// Minimum permission level per command.
const REQUIRED = {
  start: 'admin', stop: 'admin', restart: 'admin', say: 'admin',
  whitelist: 'admin', difficulty: 'admin', seed: 'admin', backup: 'admin', restore: 'admin',
  ban: 'moderator', unban: 'moderator', kick: 'moderator', help: 'public',
};

const builders = () => [
  new SlashCommandBuilder().setName('start').setDescription('Start the Minecraft server'),
  new SlashCommandBuilder().setName('stop').setDescription('Stop the server (confirmation required)'),
  new SlashCommandBuilder().setName('restart').setDescription('Restart the server (confirmation required)'),
  new SlashCommandBuilder().setName('status').setDescription('Server status, players and TPS'),
  new SlashCommandBuilder().setName('players').setDescription('List online players'),
  new SlashCommandBuilder().setName('say').setDescription('Broadcast an in-game message')
    .addStringOption((o) => o.setName('message').setDescription('Message').setRequired(true)),
  new SlashCommandBuilder().setName('whitelist').setDescription('Manage the whitelist')
    .addSubcommand((s) => s.setName('add').setDescription('Add a player').addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true)))
    .addSubcommand((s) => s.setName('remove').setDescription('Remove a player').addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true)))
    .addSubcommand((s) => s.setName('list').setDescription('List whitelisted players')),
  new SlashCommandBuilder().setName('difficulty').setDescription('Change difficulty')
    .addStringOption((o) => o.setName('level').setDescription('Difficulty').setRequired(true)
      .addChoices({ name: 'peaceful', value: 'peaceful' }, { name: 'easy', value: 'easy' }, { name: 'normal', value: 'normal' }, { name: 'hard', value: 'hard' })),
  new SlashCommandBuilder().setName('seed').setDescription('Show the world seed (admin)'),
  new SlashCommandBuilder().setName('serverinfo').setDescription('Detailed server information'),
  new SlashCommandBuilder().setName('health').setDescription('Overall server health'),
  new SlashCommandBuilder().setName('player').setDescription('Player information')
    .addStringOption((o) => o.setName('name').setDescription('Player name').setRequired(true)),
  new SlashCommandBuilder().setName('ban').setDescription('Ban a player')
    .addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason')),
  new SlashCommandBuilder().setName('unban').setDescription('Unban a player')
    .addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true)),
  new SlashCommandBuilder().setName('kick').setDescription('Kick a player')
    .addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true))
    .addStringOption((o) => o.setName('reason').setDescription('Reason')),
  new SlashCommandBuilder().setName('seen').setDescription('Last join/leave seen in logs')
    .addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true)),
  new SlashCommandBuilder().setName('playtime').setDescription('Total recorded playtime')
    .addStringOption((o) => o.setName('player').setDescription('Name').setRequired(true)),
  new SlashCommandBuilder().setName('topplayers').setDescription('Playtime leaderboard'),
  new SlashCommandBuilder().setName('performance').setDescription('Comprehensive performance report'),
  new SlashCommandBuilder().setName('tps').setDescription('Server TPS'),
  new SlashCommandBuilder().setName('memory').setDescription('RAM usage'),
  new SlashCommandBuilder().setName('cpu').setDescription('System CPU usage'),
  new SlashCommandBuilder().setName('disk').setDescription('Disk usage'),
  new SlashCommandBuilder().setName('ping').setDescription('Latency to the server port'),
  new SlashCommandBuilder().setName('chunks').setDescription('Loaded chunks (availability)'),
  new SlashCommandBuilder().setName('entities').setDescription('Entity counts (availability)'),
  new SlashCommandBuilder().setName('backup').setDescription('Backup management')
    .addSubcommand((s) => s.setName('create').setDescription('Create a backup now'))
    .addSubcommand((s) => s.setName('info').setDescription('Show backup details').addStringOption((o) => o.setName('id').setDescription('Backup id').setRequired(true)))
    .addSubcommand((s) => s.setName('delete').setDescription('Delete a backup').addStringOption((o) => o.setName('id').setDescription('Backup id').setRequired(true))),
  new SlashCommandBuilder().setName('backups').setDescription('List backups'),
  new SlashCommandBuilder().setName('restore').setDescription('Restore a backup (confirmation required)')
    .addStringOption((o) => o.setName('id').setDescription('Backup id').setRequired(true)),
  new SlashCommandBuilder().setName('logs').setDescription('Recent server log lines')
    .addIntegerOption((o) => o.setName('lines').setDescription('Lines (default 20, max 50)').setMinValue(1).setMaxValue(50))
    .addStringOption((o) => o.setName('filter').setDescription('Only lines containing this text')),
  new SlashCommandBuilder().setName('help').setDescription('List commands'),
];

export function buildCommandData() {
  return builders().map((b) => b.toJSON());
}

export function truncate(text, max = 1990) {
  return text.length > max ? text.slice(0, max - 3) + '...' : text;
}

const gb = (b) => (b / 1e9).toFixed(1);
const esc = (s) => String(s || '').replace(/[\r\n`]/g, ' ').slice(0, 200);

// Per-user cooldown + rate limit. Process-local, which is fine for one bot.
const lastSeen = new Map();
const hits = new Map();
function rateLimited(userId) {
  const now = Date.now();
  if (now - (lastSeen.get(userId) || 0) < 1500) return true;
  lastSeen.set(userId, now);
  const arr = (hits.get(userId) || []).filter((t) => now - t < 60000);
  if (arr.length >= 20) return true;
  arr.push(now);
  hits.set(userId, arr);
  return false;
}

async function startReply(interaction, required) {
  const ephemeral = required === 'admin' || required === 'moderator' || required === 'owner';
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
}

async function route(interaction, deps, level) {
  const { controller, config, ui, metrics, players, backup, audit } = deps;
  const name = interaction.commandName;
  const opt = interaction.options;
  const worldDir = path.join(config.server.dir, 'world');
  const E = ui.embed;
  const C = ui.colors;

  if (name === 'help') {
    return interaction.reply({
      embeds: [E('Commands', [
        '**Server (admin):** /start /stop /restart /say /whitelist /difficulty /seed',
        '**Players (mod):** /ban /unban /kick',
        '**Players (view):** /players /player /seen /playtime /topplayers',
        '**Monitoring:** /status /health /performance /tps /memory /cpu /disk /ping /chunks /entities /serverinfo',
        '**Backups:** /backup create|info|delete /backups /restore',
        '**Logs:** /logs',
        'Dangerous actions show a confirmation button.',
      ].join('\n'), C.BLUE)],
      flags: MessageFlags.Ephemeral,
    });
  }

  // Destructive actions require a button confirmation.
  if (name === 'stop') {
    return ui.confirm(interaction, {
      title: 'Stop server', body: 'Stop the Minecraft server now?',
      onConfirm: async () => { await controller.stop(); return 'Server stopped.'; },
    });
  }
  if (name === 'restart') {
    return ui.confirm(interaction, {
      title: 'Restart server', body: 'Restart the Minecraft server now?',
      onConfirm: async () => { await controller.restart(); return 'Server restarted.'; },
    });
  }
  if (name === 'restore') {
    const id = opt.getString('id', true);
    if (!BACKUP_ID.test(id)) return interaction.reply({ content: 'Invalid backup id.', flags: MessageFlags.Ephemeral });
    return ui.confirm(interaction, {
      title: 'Restore backup', body: `Restore **${id}**?\nThe current world is backed up first and moved aside.`,
      onConfirm: async () => {
        const r = await backup.restoreBackup({ worldDir, backupDir: config.backup.dir, id, keep: config.backup.keep, rcon: controller.getRcon(), controller });
        if (!r.ok) throw new Error(r.reason);
        return `Restored **${id}**. Safety backup: \`${r.value.safetyBackup}\`.`;
      },
    });
  }
  if (name === 'backup' && opt.getSubcommand() === 'delete') {
    const id = opt.getString('id', true);
    if (!BACKUP_ID.test(id)) return interaction.reply({ content: 'Invalid backup id.', flags: MessageFlags.Ephemeral });
    return ui.confirm(interaction, {
      title: 'Delete backup', body: `Delete backup **${id}**? This cannot be undone.`,
      onConfirm: async () => {
        const r = await backup.deleteBackup(config.backup.dir, id);
        if (!r.ok) throw new Error(r.reason);
        return `Deleted \`${id}\`.`;
      },
    });
  }

  await startReply(interaction, REQUIRED[name] || 'viewer');

  switch (name) {
    case 'start': {
      const r = await controller.start('manual');
      return edit(interaction, E('Server', r.alreadyRunning ? 'Already running.' : 'Started (background — no window).', C.GREEN));
    }
    case 'status': {
      const [tps, online] = await Promise.all([metrics.readTps(controller), players.onlinePlayers(controller)]);
      return edit(interaction, E('Status', '', controller.isRunning() ? C.GREEN : C.RED, [
        { name: 'State', value: controller.state, inline: true },
        { name: 'Uptime', value: controller.isRunning() ? `${Math.round(controller.getUptimeMs() / 1000)}s` : '-', inline: true },
        { name: 'Players', value: online.ok ? String(online.value.length) : 'n/a', inline: true },
        { name: 'TPS', value: tps.ok ? `${tps.value.m1} / ${tps.value.m5} / ${tps.value.m15}` : 'n/a', inline: false },
      ]));
    }
    case 'players': {
      const online = await players.onlinePlayers(controller);
      if (!online.ok) return edit(interaction, E('Players', 'Unavailable: ' + online.reason, C.RED));
      return edit(interaction, E('Online players', online.value.length ? online.value.join(', ') : 'Nobody online.', C.BLUE));
    }
    case 'say': {
      await controller.runCommand('say ' + esc(opt.getString('message', true)));
      return edit(interaction, E('Sent', 'Message broadcast.', C.GREEN));
    }
    case 'seed': {
      const out = await controller.runCommand('seed');
      return edit(interaction, E('World seed', '`' + String(out).replace(/\u00a7./g, '').slice(0, 300) + '`', C.BLUE));
    }
    case 'difficulty': {
      const lvl = opt.getString('level', true);
      await controller.runCommand('difficulty ' + lvl);
      return edit(interaction, E('Difficulty', 'Set to **' + lvl + '**.', C.GREEN));
    }
    case 'whitelist': {
      const sub = opt.getSubcommand();
      if (sub === 'list') {
        const out = await controller.runCommand('whitelist list');
        return edit(interaction, E('Whitelist', '```' + String(out).replace(/\u00a7./g, '').slice(0, 1500) + '```', C.BLUE));
      }
      const player = opt.getString('player', true);
      if (!PLAYER.test(player)) return edit(interaction, E('Invalid', 'Invalid player name.', C.RED));
      const out = await controller.runCommand(`whitelist ${sub} ${player}`);
      return edit(interaction, E('Whitelist', String(out).replace(/\u00a7./g, '').slice(0, 800) || 'OK', C.GREEN));
    }
    case 'serverinfo': {
      const online = await players.onlinePlayers(controller);
      return edit(interaction, E('Server info', '', C.BLUE, [
        { name: 'Software', value: `Paper (${config.server.jar})`, inline: true },
        { name: 'Address', value: `${config.rcon.host}:${config.server.port}`, inline: true },
        { name: 'Heap', value: `${config.server.minHeap}/${config.server.maxHeap}`, inline: true },
        { name: 'Max players', value: 'see /players', inline: true },
        { name: 'World dir', value: '`' + config.server.dir + '`', inline: false },
      ]));
    }
    case 'health': {
      const [tps, mspt, disk] = await Promise.all([metrics.readTps(controller), metrics.readMspt(controller), metrics.readDisk(config.server.dir)]);
      const mem = metrics.readSystemMemory();
      const running = controller.isRunning();
      const good = running && tps.ok && tps.value.m1 >= 18;
      return edit(interaction, E('Health', good ? 'Healthy.' : (running ? 'Degraded.' : 'Offline.'), good ? C.GREEN : (running ? 0xfaa61a : C.RED), [
        { name: 'State', value: controller.state, inline: true },
        { name: 'TPS', value: tps.ok ? `${tps.value.m1}` : 'n/a', inline: true },
        { name: 'MSPT', value: mspt.ok ? `${mspt.value.avg} ms` : 'n/a', inline: true },
        { name: 'System RAM', value: `${gb(mem.value.used)} / ${gb(mem.value.total)} GB`, inline: true },
        { name: 'Disk free', value: disk.ok ? `${gb(disk.value.free)} GB` : 'n/a', inline: true },
      ]));
    }
    case 'player': case 'playtime': {
      const pname = opt.getString('name') || opt.getString('player', true);
      if (!PLAYER.test(pname)) return edit(interaction, E('Invalid', 'Invalid player name.', C.RED));
      const info = await players.playerInfo({ serverDir: config.server.dir, controller, name: pname });
      const fields = [
        { name: 'Known', value: info.known ? 'yes' : 'no', inline: true },
        { name: 'Online', value: info.online == null ? 'n/a' : (info.online ? 'yes' : 'no'), inline: true },
        { name: 'Playtime', value: info.playtimeSeconds == null ? 'no stats' : formatDuration(info.playtimeSeconds), inline: true },
        { name: 'Whitelisted', value: info.whitelisted ? 'yes' : 'no', inline: true },
        { name: 'OP', value: info.op ? 'yes' : 'no', inline: true },
        { name: 'Banned', value: info.banned ? 'yes' : 'no', inline: true },
      ];
      if (info.uuid) fields.push({ name: 'UUID', value: '`' + info.uuid + '`', inline: false });
      return edit(interaction, E('Player: ' + info.name, '', C.BLUE, fields));
    }
    case 'seen': {
      const pname = opt.getString('player', true);
      if (!PLAYER.test(pname)) return edit(interaction, E('Invalid', 'Invalid player name.', C.RED));
      const r = await players.lastSeen({ serverDir: config.server.dir, name: pname });
      if (!r.ok) return edit(interaction, E('Last seen', 'Unavailable: ' + r.reason, C.GREY));
      return edit(interaction, E('Last seen', `**${pname}** ${r.value.event} at <t:${Math.floor(Date.parse(r.value.at) / 1000)}:f> (logs: ${r.value.source})`, C.BLUE));
    }
    case 'topplayers': {
      const rows = await players.topPlayers({ serverDir: config.server.dir, limit: 15 });
      const lines = rows.length ? rows.map((r, i) => `${i + 1}. ${r.name} — ${formatDuration(r.seconds)}`) : ['No stats recorded yet.'];
      return edit(interaction, E('Playtime leaderboard', lines.join('\n'), C.BLUE));
    }
    case 'ban': case 'kick': {
      const player = opt.getString('player', true);
      if (!PLAYER.test(player)) return edit(interaction, E('Invalid', 'Invalid player name.', C.RED));
      const reason = esc(opt.getString('reason') || '');
      const cmd = name === 'ban' ? `ban ${player} ${reason}` : `kick ${player} ${reason}`;
      const out = await controller.runCommand(cmd.trim());
      return edit(interaction, E(name === 'ban' ? 'Banned' : 'Kicked', String(out).replace(/\u00a7./g, '').slice(0, 800) || 'OK', C.GREEN));
    }
    case 'unban': {
      const player = opt.getString('player', true);
      if (!PLAYER.test(player)) return edit(interaction, E('Invalid', 'Invalid player name.', C.RED));
      const out = await controller.runCommand(`pardon ${player}`);
      return edit(interaction, E('Unbanned', String(out).replace(/\u00a7./g, '').slice(0, 800) || 'OK', C.GREEN));
    }
    case 'performance': {
      const [tps, mspt, cpu, rss, disk] = await Promise.all([
        metrics.readTps(controller), metrics.readMspt(controller), metrics.readCpuPercent(),
        metrics.readJavaRss(), metrics.readDisk(config.server.dir),
      ]);
      const mem = metrics.readSystemMemory();
      return edit(interaction, E('Performance', '', C.BLUE, [
        { name: 'TPS (1/5/15m)', value: tps.ok ? `${tps.value.m1} / ${tps.value.m5} / ${tps.value.m15}` : 'n/a', inline: true },
        { name: 'MSPT avg/max', value: mspt.ok ? `${mspt.value.avg} / ${mspt.value.max} ms` : 'n/a', inline: true },
        { name: 'CPU (system)', value: cpu.ok ? `${cpu.value.toFixed(0)}%` : 'n/a', inline: true },
        { name: 'System RAM', value: `${gb(mem.value.used)} / ${gb(mem.value.total)} GB`, inline: true },
        { name: 'Java RSS', value: rss.ok ? `${(rss.value.bytes / 1e9).toFixed(2)} GB (${rss.value.procs} proc)` : 'n/a', inline: true },
        { name: 'Disk free', value: disk.ok ? `${gb(disk.value.free)} GB` : 'n/a', inline: true },
      ]));
    }
    case 'tps': {
      const tps = await metrics.readTps(controller);
      return edit(interaction, tps.ok
        ? E('TPS', `1m: **${tps.value.m1}** · 5m: **${tps.value.m5}** · 15m: **${tps.value.m15}**`, C.BLUE)
        : E('TPS', 'Unavailable: ' + tps.reason, C.RED));
    }
    case 'memory': {
      const mem = metrics.readSystemMemory();
      const rss = await metrics.readJavaRss();
      return edit(interaction, E('Memory', '', C.BLUE, [
        { name: 'System used', value: `${gb(mem.value.used)} / ${gb(mem.value.total)} GB`, inline: true },
        { name: 'Java RSS', value: rss.ok ? `${(rss.value.bytes / 1e9).toFixed(2)} GB` : 'n/a', inline: true },
      ]));
    }
    case 'cpu': {
      const cpu = await metrics.readCpuPercent();
      return edit(interaction, E('CPU', cpu.ok ? `System-wide: **${cpu.value.toFixed(0)}%**` : 'Unavailable: ' + cpu.reason, C.BLUE));
    }
    case 'disk': {
      const d = await metrics.readDisk(config.server.dir);
      if (!d.ok) return edit(interaction, E('Disk', 'Unavailable: ' + d.reason, C.RED));
      return edit(interaction, E('Disk', '', C.BLUE, [
        { name: 'Used', value: `${gb(d.value.used)} GB`, inline: true },
        { name: 'Free', value: `${gb(d.value.free)} GB`, inline: true },
        { name: 'Total', value: `${gb(d.value.total)} GB`, inline: true },
      ]));
    }
    case 'ping': {
      const p = await metrics.readPing('127.0.0.1', config.server.port);
      return edit(interaction, E('Ping', p.ok ? `Server port latency: **${p.value.toFixed(1)} ms** (local)` : 'Unavailable: ' + p.reason, p.ok ? C.BLUE : C.RED));
    }
    case 'chunks': {
      const c = metrics.unavailableChunks();
      return edit(interaction, E('Loaded chunks', 'Unavailable — ' + c.reason, C.GREY));
    }
    case 'entities': {
      const c = metrics.unavailableEntities();
      return edit(interaction, E('Entity counts', 'Unavailable — ' + c.reason, C.GREY));
    }
    case 'backup': {
      const sub = opt.getSubcommand();
      if (sub === 'create') {
        const m = await backup.createBackup({ worldDir, backupDir: config.backup.dir, keep: config.backup.keep, rcon: controller.getRcon(), kind: 'manual' });
        return edit(interaction, E('Backup created', `\`${m.id}\` — ${(m.bytes / 1048576).toFixed(1)} MB, verified: ${m.verified}`, C.GREEN));
      }
      if (sub === 'info') {
        const id = opt.getString('id', true);
        if (!BACKUP_ID.test(id)) return edit(interaction, E('Invalid', 'Invalid backup id.', C.RED));
        const meta = await backup.getBackup(config.backup.dir, id);
        if (!meta) return edit(interaction, E('Not found', 'No such backup.', C.RED));
        const v = await backup.verifyBackup(config.backup.dir, id);
        return edit(interaction, E('Backup ' + id, '', C.BLUE, [
          { name: 'Created', value: meta.created || '?', inline: true },
          { name: 'Size', value: meta.bytes ? `${(meta.bytes / 1048576).toFixed(1)} MB` : '?', inline: true },
          { name: 'Kind', value: meta.kind || '?', inline: true },
          { name: 'Integrity', value: v.ok ? 'OK' : 'FAILED: ' + (v.reason || 'hash mismatch'), inline: true },
        ]));
      }
    }
    case 'backups': {
      const list = await backup.listBackups(config.backup.dir);
      if (!list.length) return edit(interaction, E('Backups', 'No backups yet.', C.GREY));
      const pages = [];
      for (let i = 0; i < list.length; i += 10) {
        pages.push(list.slice(i, i + 10).map((b) => `\`${b.id}\` — ${(b.bytes / 1048576).toFixed(1)} MB — ${b.kind}`).join('\n'));
      }
      return ui.paginate(interaction, { title: 'Backups', pages });
    }
    case 'logs': {
      const n = opt.getInteger('lines') ?? 20;
      const filter = opt.getString('filter') || '';
      const lines = await tailLines(deps.logFile, n, filter);
      const body = lines.length ? '```\n' + lines.join('\n').slice(0, 1800) + '\n```' : 'No lines.';
      return edit(interaction, E('Logs' + (filter ? ` (filter: ${esc(filter)})` : ''), body, C.BLUE));
    }
    default:
      return edit(interaction, E('Unknown', 'Unknown command.', C.RED));
  }
}

async function edit(interaction, embed) {
  return interaction.editReply({ embeds: [embed] });
}

export async function handleInteraction(interaction, deps) {
  const { config, audit, logger } = deps;
  const level = levelOf(interaction.member, interaction.user.id, config);
  const required = REQUIRED[interaction.commandName] || 'viewer';

  if (!can(level, required, config)) {
    await audit.record({ user: interaction.user.id, command: interaction.commandName, allowed: false, level });
    return interaction.reply({ content: 'You do not have permission to use this command.', flags: MessageFlags.Ephemeral });
  }
  if (rateLimited(interaction.user.id)) {
    return interaction.reply({ content: 'Slow down a moment.', flags: MessageFlags.Ephemeral });
  }

  await audit.record({
    user: interaction.user.id, command: interaction.commandName,
    sub: interaction.options.getSubcommand(false) || null, level, allowed: true,
  });

  try {
    await route(interaction, deps, level);
  } catch (e) {
    logger.error?.(`[${interaction.commandName}] ${e.message}`);
    const embed = deps.ui.embed('Error', truncate(e.message), deps.ui.colors.RED);
    if (interaction.deferred || interaction.replied) await interaction.editReply({ embeds: [embed] }).catch(() => {});
    else await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral }).catch(() => {});
  }
}
