import path from 'node:path';
import { EmbedBuilder } from 'discord.js';

export function createScheduler({ client, config, controller, state, services, logger = console }) {
  const cfg = config.automation;
  const worldDir = path.join(config.server.dir, 'world');
  let tickTimer = null;
  let dashTimer = null;
  const now = () => Date.now();

  async function channel(key) {
    const id = config.channels[key];
    if (!id) return null;
    try { const ch = await client.channels.fetch(id); return ch?.isTextBased?.() ? ch : null; }
    catch { return null; }
  }

  async function notify(key, payload) {
    const ch = await channel(key);
    if (ch) ch.send(payload).catch((e) => logger.error?.(`notify ${key}: ${e.message}`));
  }

  function alertOnce(keyName, message) {
    const key = 'alert_' + keyName;
    const last = state.get(key, 0);
    if (now() - last > 3600000) {
      state.set(key, now());
      notify('log', { content: '⚠️ ' + message }).catch(() => {});
    }
  }

  async function tick() {
    try {
      if (!state.get('lastAutoBackup')) state.set('lastAutoBackup', now());
      if (cfg.autobackupMinutes > 0 && controller.isRunning() &&
          now() - state.get('lastAutoBackup') >= cfg.autobackupMinutes * 60000) {
        state.set('lastAutoBackup', now());
        services.backup.createBackup({
          worldDir, backupDir: config.backup.dir, keep: config.backup.keep,
          rcon: controller.getRcon(), kind: 'auto',
        }).then((m) => notify('log', { content: `💾 Auto-backup \`${m.id}\` (${(m.bytes / 1048576).toFixed(1)} MB)` }))
          .catch((e) => logger.error?.('auto backup failed: ' + e.message));
      }

      if (cfg.restartEveryMinutes > 0 && controller.isRunning() &&
          now() - state.get('lastSchedRestart', now()) >= cfg.restartEveryMinutes * 60000) {
        state.set('lastSchedRestart', now());
        notify('log', { content: '🔁 Scheduled restart...' }).catch(() => {});
        controller.restart().catch((e) => logger.error?.('scheduled restart: ' + e.message));
      }

      if (cfg.announceEveryMinutes > 0 && cfg.announceMessage &&
          now() - state.get('lastAnnounce', now()) >= cfg.announceEveryMinutes * 60000) {
        state.set('lastAnnounce', now());
        notify('announce', { content: cfg.announceMessage }).catch(() => {});
      }

      if (cfg.idleShutdownMinutes > 0 && controller.isRunning()) {
        const online = await services.players.onlinePlayers(controller);
        if (online.ok && online.value.length === 0) {
          if (!state.get('idleSince')) state.set('idleSince', now());
          else if (now() - state.get('idleSince') >= cfg.idleShutdownMinutes * 60000) {
            state.set('idleSince', 0);
            notify('log', { content: '😴 No players for a while — shutting down.' }).catch(() => {});
            await controller.stop();
          }
        } else {
          state.set('idleSince', 0);
        }
      }

      if (cfg.diskFreeAlertGb > 0) {
        const d = await services.metrics.readDisk(config.server.dir);
        if (d.ok && d.value.free / 1e9 < cfg.diskFreeAlertGb) {
          alertOnce('disk', `Low disk space: ${(d.value.free / 1e9).toFixed(1)} GB free`);
        }
      }
      if (cfg.ramAlertPercent > 0) {
        const m = services.metrics.readSystemMemory();
        const pct = (m.value.used / m.value.total) * 100;
        if (pct > cfg.ramAlertPercent) alertOnce('ram', `High RAM usage: ${pct.toFixed(0)}%`);
      }
    } catch (e) {
      logger.error?.('scheduler tick: ' + e.message);
    }
  }

  async function dashboard() {
    const ch = await channel('monitor');
    if (!ch) return;
    const [tps, mspt, rss, disk, online, backups] = await Promise.all([
      services.metrics.readTps(controller),
      services.metrics.readMspt(controller),
      services.metrics.readJavaRss(),
      services.metrics.readDisk(config.server.dir),
      services.players.onlinePlayers(controller),
      services.backup.listBackups(config.backup.dir).catch(() => []),
    ]);
    const mem = services.metrics.readSystemMemory();
    const running = controller.isRunning();
    const gb = (b) => (b / 1e9).toFixed(1);

    const embed = new EmbedBuilder()
      .setTitle('🧭 Server Dashboard')
      .setColor(running ? 0x57f287 : 0xed4245)
      .setTimestamp()
      .addFields(
        { name: 'Status', value: running ? `🟢 Online (${Math.round(controller.getUptimeMs() / 1000)}s)` : '🔴 Stopped', inline: true },
        { name: 'Players', value: online.ok ? String(online.value.length) : 'n/a', inline: true },
        { name: 'TPS', value: tps.ok ? `${tps.value.m1} / ${tps.value.m5} / ${tps.value.m15}` : 'n/a', inline: true },
        { name: 'MSPT', value: mspt.ok ? `${mspt.value.avg} ms (max ${mspt.value.max})` : 'n/a', inline: true },
        { name: 'System RAM', value: `${gb(mem.value.used)} / ${gb(mem.value.total)} GB`, inline: true },
        { name: 'Java RSS', value: rss.ok ? `${(rss.value.bytes / 1e9).toFixed(2)} GB` : 'n/a', inline: true },
        { name: 'Disk free', value: disk.ok ? `${gb(disk.value.free)} GB` : 'n/a', inline: true },
        { name: 'Last backup', value: backups[0]?.id || 'never', inline: true },
      );

    const id = state.get('dashboardMessageId');
    if (id) {
      try { const msg = await ch.messages.fetch(id); await msg.edit({ embeds: [embed] }); return; }
      catch { /* message gone, send a new one */ }
    }
    const sent = await ch.send({ embeds: [embed] });
    state.set('dashboardMessageId', sent.id);
  }

  return {
    start() {
      tick().catch(() => {});
      tickTimer = setInterval(() => tick().catch(() => {}), 30000);
      tickTimer.unref?.();
      if (cfg.dashboardMinutes > 0 && config.channels.monitor &&
          config.channels.monitor !== config.channels.panel) {
        dashboard().catch(() => {});
        dashTimer = setInterval(() => dashboard().catch(() => {}), cfg.dashboardMinutes * 60000);
        dashTimer.unref?.();
      }
    },
    stop() { clearInterval(tickTimer); clearInterval(dashTimer); },
  };
}
