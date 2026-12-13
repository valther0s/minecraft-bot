import path from 'node:path';

// Mirrors the flags in E:\minecarft\start.bat. Change both if you tune the JVM.
const FLAGS = [
  '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200',
  '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:+AlwaysPreTouch',
  '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=4M',
  '-XX:G1ReservePercent=20', '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4',
  '-XX:InitiatingHeapOccupancyPercent=15', '-XX:G1MixedGCLiveThresholdPercent=90',
  '-XX:G1RSetUpdatingPauseTimePercent=5', '-XX:SurvivorRatio=32',
  '-XX:+PerfDisableSharedMem', '-XX:MaxTenuringThreshold=1',
  '-Dusing.aikars.flags=https://mcflags.emc.gs', '-Daikars.new.flags=true',
];

const ids = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function parseConfig(env) {
  const required = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'ADMIN_IDS', 'RCON_PASSWORD'];
  const missing = required.filter((k) => !env[k]);
  if (missing.length) throw new Error('Missing required env: ' + missing.join(', '));

  const dir = env.SERVER_DIR || 'E:\\minecarft';
  const ownerIds = ids(env.OWNER_IDS || env.ADMIN_IDS);

  return {
    token: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    guildId: env.GUILD_ID || '',
    adminIds: ownerIds,
    roles: {
      ownerIds,
      adminRoles: ids(env.ADMIN_ROLE_IDS),
      moderatorRoles: ids(env.MODERATOR_ROLE_IDS),
      viewerRoles: ids(env.VIEWER_ROLE_IDS),
    },
    channels: {
      monitor: env.MONITOR_CHANNEL_ID || '',
      log: env.LOG_CHANNEL_ID || '',
      console: env.CONSOLE_CHANNEL_ID || env.LOG_CHANNEL_ID || '',
      panel: env.PANEL_CHANNEL_ID || env.MONITOR_CHANNEL_ID || env.CONSOLE_CHANNEL_ID || env.LOG_CHANNEL_ID || '',
      announce: env.ANNOUNCE_CHANNEL_ID || '',
      audit: env.AUDIT_CHANNEL_ID || '',
    },
    panel: {
      // Discord allows ~5 edits / 5s per channel; 10s is a safe floor.
      seconds: clamp(num(env.PANEL_SECONDS, 15), 10, 300),
    },
    console: {
      // Discord allows ~5 edits / 5s per channel; 5s is the safe floor.
      seconds: clamp(num(env.CONSOLE_SECONDS, 6), 5, 60),
      lines: clamp(num(env.CONSOLE_LINES, 18), 5, 40),
    },
    automation: {
      autobackupMinutes: num(env.AUTOBACKUP_MINUTES, 0),
      restartEveryMinutes: num(env.RESTART_EVERY_MINUTES, 0),
      announceEveryMinutes: num(env.ANNOUNCE_EVERY_MINUTES, 0),
      announceMessage: env.ANNOUNCE_MESSAGE || '',
      dashboardMinutes: num(env.DASHBOARD_MINUTES, 5),
      idleShutdownMinutes: num(env.IDLE_SHUTDOWN_MINUTES, 0),
      diskFreeAlertGb: num(env.DISK_FREE_ALERT_GB, 0),
      ramAlertPercent: num(env.RAM_ALERT_PERCENT, 0),
      crashMaxRetries: num(env.CRASH_MAX_RETRIES, 5),
      configPath: env.AUTOMATION_CONFIG || path.join(dir, 'bot', 'state.json'),
    },
    rcon: {
      host: env.RCON_HOST || '127.0.0.1',
      port: num(env.RCON_PORT, 25575),
      password: env.RCON_PASSWORD,
    },
    server: {
      dir,
      javaPath: env.JAVA_PATH || 'java',
      jar: env.SERVER_JAR || 'paper-26.4-64.jar',
      minHeap: env.MIN_HEAP || '4G',
      maxHeap: env.MAX_HEAP || '4G',
      port: num(env.SERVER_PORT, 25565),
      flags: FLAGS,
    },
    backup: {
      dir: env.BACKUP_DIR || path.join(dir, 'backups'),
      keep: num(env.BACKUP_KEEP, 10),
    },
  };
}
