import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags } from 'discord.js';
import { levelOf, can } from './permissions.js';

const GREEN = 0x57f287;
const RED = 0xed4245;
const BLUE = 0x5865f2;
const GREY = 0x99aab5;

const gb = (b) => (b / 1e9).toFixed(1);

function uptime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}

// Pure so the layout can be tested without a Discord connection.
export function buildPanelEmbed(data) {
  const {
    running, playerCount, players = [], tps, mspt, rss, disk, mem,
    lastBackup, port, uptimeMs,
  } = data;
  const names = players.slice(0, 20).join(', ').slice(0, 1024);
  const onlineField = !running
    ? 'Server offline'
    : playerCount == null
      ? 'n/a'
      : (playerCount ? names : 'Nobody online');

  return new EmbedBuilder()
    .setTitle('🧭 Server Panel')
    .setColor(running ? GREEN : RED)
    .setFooter({ text: `localhost:${port}` })
    .setTimestamp()
    .addFields(
      { name: 'Status', value: running ? `🟢 Running\nUptime ${uptime(uptimeMs)}` : '🔴 Stopped', inline: true },
      { name: 'Players', value: playerCount == null ? 'n/a' : `${playerCount} online`, inline: true },
      { name: 'TPS', value: tps?.ok ? `${tps.value.m1} / ${tps.value.m5} / ${tps.value.m15}` : '—', inline: true },
      { name: 'Online', value: onlineField, inline: false },
      { name: 'MSPT', value: mspt?.ok ? `${mspt.value.avg} ms (max ${mspt.value.max})` : '—', inline: true },
      { name: 'RAM', value: mem ? `${gb(mem.used)} / ${gb(mem.total)} GB` : 'n/a', inline: true },
      { name: 'Java RSS', value: rss?.ok ? `${(rss.value.bytes / 1e9).toFixed(2)} GB` : '—', inline: true },
      { name: 'Disk free', value: disk?.ok ? `${gb(disk.value.free)} GB` : '—', inline: true },
      { name: 'Last backup', value: lastBackup || 'never', inline: true },
    );
}

function button(id, label, style) {
  return new ButtonBuilder().setCustomId('panel:' + id).setLabel(label).setStyle(style);
}

export function panelRows(running) {
  return [
    new ActionRowBuilder().addComponents(
      button('refresh', 'Refresh', ButtonStyle.Secondary),
      button('players', 'Players', ButtonStyle.Primary),
      button('performance', 'Performance', ButtonStyle.Primary),
      button('backups', 'Backups', ButtonStyle.Secondary),
    ),
    new ActionRowBuilder().addComponents(
      button('start', 'Start', ButtonStyle.Success).setDisabled(running),
      button('restart', 'Restart', ButtonStyle.Secondary).setDisabled(!running),
      button('stop', 'Stop', ButtonStyle.Danger).setDisabled(!running),
    ),
  ];
}

export function createServerPanel({
  client, config, controller, state, services, ui, audit, logger = console,
}) {
  const { metrics, players, backup } = services;
  const cfg = config.panel;
  let timer = null;
  let busy = false;
  const lastClick = new Map();

  async function channel() {
    const id = config.channels.panel;
    if (!id) return null;
    try {
      const ch = await client.channels.fetch(id);
      return ch?.isTextBased?.() ? ch : null;
    } catch {
      return null;
    }
  }

  async function buildEmbed() {
    const running = controller.isRunning();
    const [tps, mspt, online, rss, disk, backups] = await Promise.all([
      running ? metrics.readTps(controller) : { ok: false },
      running ? metrics.readMspt(controller) : { ok: false },
      running ? players.onlinePlayers(controller) : { ok: false },
      metrics.readJavaRss(),
      metrics.readDisk(config.server.dir),
      backup.listBackups(config.backup.dir).catch(() => []),
    ]);
    const mem = metrics.readSystemMemory();
    return buildPanelEmbed({
      running,
      playerCount: online.ok ? online.value.length : null,
      players: online.ok ? online.value : [],
      tps, mspt, rss, disk, mem,
      lastBackup: backups[0]?.id || null,
      port: config.server.port,
      uptimeMs: controller.getUptimeMs(),
    });
  }

  async function refresh(force = false) {
    if (busy) return;
    busy = true;
    try {
      const ch = await channel();
      if (!ch) return;
      const payload = {
        embeds: [await buildEmbed()],
        components: panelRows(controller.isRunning()),
      };
      const id = state.get('panelMessageId');
      if (id) {
        try {
          const msg = await ch.messages.fetch(id);
          await msg.edit(payload);
          return;
        } catch { /* deleted; post a new one */ }
      }
      const sent = await ch.send(payload);
      state.set('panelMessageId', sent.id);
    } catch (e) {
      logger.error?.('server panel: ' + e.message);
    } finally {
      busy = false;
    }
  }

  async function requirePermission(interaction, action) {
    const level = levelOf(interaction.member, interaction.user.id, config);
    const admin = action === 'start' || action === 'stop' || action === 'restart';
    const ok = can(level, admin ? 'admin' : 'viewer', config);
    // Refresh already acked with deferUpdate, so it must not overwrite the
    // panel with an error — send an ephemeral follow-up instead.
    const deny = (content) => (action === 'refresh'
      ? interaction.followUp({ content, flags: MessageFlags.Ephemeral })
      : interaction.editReply({ content }));
    await audit.record({
      user: interaction.user.id, command: 'panel', sub: action, level, allowed: ok,
    }).catch(() => {});
    if (!ok) {
      await deny('You do not have permission to use that button.');
      return false;
    }
    const now = Date.now();
    if (now - (lastClick.get(interaction.user.id) || 0) < 1000) {
      await deny('Slow down a moment.');
      return false;
    }
    lastClick.set(interaction.user.id, now);
    return true;
  }

  async function info(interaction, embed) {
    await interaction.editReply({ embeds: [embed] });
  }

  async function handleButton(interaction) {
    if (!interaction.customId?.startsWith('panel:')) return false;
    const action = interaction.customId.slice('panel:'.length);

    try {
      // Acknowledge within Discord's 3s window before any RCON/metrics work.
      if (action === 'refresh') await interaction.deferUpdate();
      else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (!(await requirePermission(interaction, action))) return true;

      if (action === 'refresh') {
        const payload = {
          embeds: [await buildEmbed()],
          components: panelRows(controller.isRunning()),
        };
        await interaction.editReply(payload);
        return true;
      }

      if (action === 'players') {
        const online = await players.onlinePlayers(controller);
        const e = online.ok
          ? ui.embed('Online players', online.value.length
            ? `${online.value.length} online\n\n${online.value.join(', ').slice(0, 1900)}`
            : 'Nobody online.', online.value.length ? BLUE : GREY)
          : ui.embed('Online players', 'Unavailable: ' + online.reason, RED);
        await info(interaction, e);
        return true;
      }

      if (action === 'performance') {
        const [tps, mspt, cpu, rss, disk] = await Promise.all([
          controller.isRunning() ? metrics.readTps(controller) : { ok: false },
          controller.isRunning() ? metrics.readMspt(controller) : { ok: false },
          metrics.readCpuPercent(),
          metrics.readJavaRss(),
          metrics.readDisk(config.server.dir),
        ]);
        const mem = metrics.readSystemMemory();
        await info(interaction, ui.embed('Performance', '', BLUE, [
          { name: 'TPS (1/5/15m)', value: tps.ok ? `${tps.value.m1} / ${tps.value.m5} / ${tps.value.m15}` : '—', inline: true },
          { name: 'MSPT avg/max', value: mspt.ok ? `${mspt.value.avg} / ${mspt.value.max} ms` : '—', inline: true },
          { name: 'CPU (system)', value: cpu.ok ? `${cpu.value.toFixed(0)}%` : '—', inline: true },
          { name: 'System RAM', value: `${gb(mem.value.used)} / ${gb(mem.value.total)} GB`, inline: true },
          { name: 'Java RSS', value: rss.ok ? `${(rss.value.bytes / 1e9).toFixed(2)} GB` : '—', inline: true },
          { name: 'Disk free', value: disk.ok ? `${gb(disk.value.free)} GB` : '—', inline: true },
        ]));
        return true;
      }

      if (action === 'backups') {
        const list = await backup.listBackups(config.backup.dir);
        if (!list.length) {
          await info(interaction, ui.embed('Backups', 'No backups yet.', GREY));
          return true;
        }
        const pages = [];
        for (let i = 0; i < list.length; i += 10) {
          pages.push(list.slice(i, i + 10)
            .map((b) => `\`${b.id}\` — ${(b.bytes / 1048576).toFixed(1)} MB — ${b.kind}`)
            .join('\n'));
        }
        await ui.paginate(interaction, { title: 'Backups', pages });
        return true;
      }

      if (action === 'start') {
        const r = await controller.start('manual');
        await interaction.editReply({
          embeds: [ui.embed('Server', r.alreadyRunning ? 'Already running.' : 'Started (background — no window).', GREEN)],
        });
        await refresh(true);
        return true;
      }

      if (action === 'stop' || action === 'restart') {
        const restart = action === 'restart';
        await ui.confirm(interaction, {
          title: restart ? 'Restart server' : 'Stop server',
          body: restart ? 'Restart the Minecraft server now?' : 'Stop the Minecraft server now?',
          onConfirm: async () => {
            if (restart) await controller.restart();
            else await controller.stop();
            await refresh(true);
            return restart ? 'Server restarted.' : 'Server stopped.';
          },
        });
        return true;
      }

      await interaction.editReply({ content: 'Unknown panel action.' });
      return true;
    } catch (e) {
      logger.error?.(`[panel:${action}] ${e.message}`);
      const e2 = ui.embed('Error', e.message, RED);
      if (action === 'refresh') {
        await interaction.followUp({ embeds: [e2], flags: MessageFlags.Ephemeral }).catch(() => {});
      } else {
        await interaction.editReply({ embeds: [e2] }).catch(() => {});
      }
      return true;
    }
  }

  return {
    refresh,
    handleButton,
    start() {
      refresh().catch(() => {});
      timer = setInterval(() => refresh().catch(() => {}), cfg.seconds * 1000);
      timer.unref?.();
    },
    stop() { clearInterval(timer); },
  };
}
