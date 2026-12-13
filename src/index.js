import path from 'node:path';
import { Client, GatewayIntentBits, Events, EmbedBuilder } from 'discord.js';
import { parseConfig } from './config.js';
import { createServerController } from './server.js';
import { buildCommandData, handleInteraction } from './commands.js';
import { createUi } from './ui.js';
import { createAudit } from './audit.js';
import { createStateStore } from './state.js';
import { createScheduler } from './scheduler.js';
import { createLogWatcher, logPatterns, createRing, tailLines } from './logwatch.js';
import { createConsolePanel } from './console.js';
import { createServerPanel } from './panel.js';
import * as backup from './backup.js';
import * as metrics from './metrics.js';
import * as players from './players.js';

let config;
try {
  config = parseConfig(process.env);
} catch (e) {
  console.error('Config error: ' + e.message);
  console.error('Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const logger = console;
const serverDir = config.server.dir;
const logFile = path.join(serverDir, 'logs', 'latest.log');

const state = await createStateStore(config.automation.configPath);
const audit = createAudit({
  serverDir,
  logger,
  sink: (e) => notify('audit', embed(
    'Audit',
    `**${e.command || e.system || 'action'}** ${e.allowed === false ? 'denied' : 'by'} <@${e.user || 'system'}>` +
    (e.sub ? ` \`${e.sub}\`` : '') + (e.level ? ` (${e.level})` : ''),
    e.allowed === false ? 0xed4245 : 0x99aab5,
  )),
});
const ui = createUi();
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const controller = createServerController({
  config,
  logger,
  onEvent(type, data) {
    const when = new Date();
    if (type === 'started') notify('log', embed(data.alreadyRunning ? 'Server already running' : 'Server started', data.alreadyRunning ? 'Attached to the running server.' : 'The Minecraft server is up.', data.alreadyRunning ? 0x99aab5 : 0x57f287));
    else if (type === 'stopped') notify('log', embed('Server stopped', data.intentional ? 'Stopped on request.' : `Process exited (code ${data.code ?? '?'}).`, 0x99aab5));
    else if (type === 'crashed') notify('log', embed('Server crashed', `Exit code **${data.code ?? '?'}**. Restart attempt ${data.retry}/${data.maxRetries} in progress.`, 0xed4245));
    else if (type === 'crash-limit') notify('log', embed('Crash loop halted', `Gave up after ${data.retries} crashes. Manual /start required.`, 0xed4245));
    if (type === 'crashed' || type === 'crash-limit') audit.record({ system: 'crash', ...data, at: when.toISOString() }).catch(() => {});
  },
});

const deps = {
  controller, config, logger, ui, metrics, players, backup, audit,
  state, serverDir, logFile,
};

async function channel(key) {
  const id = config.channels[key];
  if (!id) return null;
  try { const ch = await client.channels.fetch(id); return ch?.isTextBased?.() ? ch : null; }
  catch { return null; }
}

function embed(title, description, color) {
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(color).setTimestamp();
}

async function notify(key, payload) {
  // Accept a bare EmbedBuilder so callers cannot accidentally send an empty
  // message (channel.send(embed) is not a valid payload).
  const body = payload instanceof EmbedBuilder ? { embeds: [payload] } : payload;
  const ch = await channel(key);
  if (ch) ch.send(body).catch((e) => logger.error?.(`notify ${key}: ${e.message}`));
}

// Highlight errors/warnings from the console, throttled so a spammy crash
// cannot flood the log channel.
let lastErrorAlert = 0;
let lastWarnAlert = 0;
const consoleRing = createRing(400);
const watcher = createLogWatcher({
  logFile,
  onLine(line) {
    consoleRing.push(line);
    const join = logPatterns.join(line);
    if (join) return notify('log', embed('Player joined', `**${join}** joined the game.`, 0x57f287));
    const leave = logPatterns.leave(line);
    if (leave) return notify('log', embed('Player left', `**${leave}** left the game.`, 0x99aab5));
    if (logPatterns.error(line) && Date.now() - lastErrorAlert > 60000) {
      lastErrorAlert = Date.now();
      notify('log', embed('Server error', '```\n' + line.slice(0, 1500) + '\n```', 0xed4245));
    } else if (logPatterns.warn(line) && Date.now() - lastWarnAlert > 120000) {
      lastWarnAlert = Date.now();
      notify('log', embed('Server warning', '```\n' + line.slice(0, 1500) + '\n```', 0xfaa61a));
    }
  },
});

const scheduler = createScheduler({
  client, config, controller, state,
  services: { backup, metrics, players },
  logger,
});

const consolePanel = createConsolePanel({
  client, config, controller, state, ring: consoleRing, logger,
});

const serverPanel = createServerPanel({
  client, config, controller, state,
  services: { metrics, players, backup },
  ui, audit, logger,
});

client.once(Events.ClientReady, async (c) => {
  try {
    const data = buildCommandData();
    await (config.guildId
      ? c.application.commands.set(data, config.guildId)
      : c.application.commands.set(data));
    logger.info(`Logged in as ${c.user.tag}; registered ${data.length} commands and ${config.server.jar} at ${serverDir}`);
  } catch (e) {
    logger.error('Command registration failed: ' + e.message);
  }
  consoleRing.seed(await tailLines(logFile, 200));
  await watcher.start();
  scheduler.start();
  if (config.channels.console) consolePanel.start();
  else logger.info('Console panel disabled: set CONSOLE_CHANNEL_ID (or LOG_CHANNEL_ID).');
  if (config.channels.panel) serverPanel.start();
  else logger.info('Server panel disabled: set PANEL_CHANNEL_ID (or MONITOR_CHANNEL_ID).');
  notify('log', embed('Bot online', 'Monitoring the Minecraft server.', 0x5865f2));
});

client.on(Events.InteractionCreate, (interaction) => {
  if (interaction.isButton()) {
    if (interaction.customId.startsWith('panel:')) {
      serverPanel.handleButton(interaction).catch((e) => logger.error('panel button: ' + e.message));
      return;
    }
    ui.handleButton(interaction).catch((e) => logger.error('button: ' + e.message));
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  handleInteraction(interaction, deps).catch((e) => logger.error(e.message));
});

async function shutdown(signal) {
  logger.info(`Shutting down (${signal})...`);
  scheduler.stop();
  consolePanel.stop();
  serverPanel.stop();
  watcher.stop();
  await state.save().catch(() => {});
  await controller.stop().catch(() => {});
  await client.destroy();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(config.token).catch((e) => {
  logger.error('Discord login failed: ' + e.message);
  process.exit(1);
});
