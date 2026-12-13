import { EmbedBuilder } from 'discord.js';

const clean = (s) => String(s).replace(/\u00a7./g, '').replace(/[\r\n]+/g, ' ').trim();

// Keeps the newest lines that still fit a Discord code block, so the panel
// shows real console output rather than a truncated wall of text.
export function consoleEmbed(lines, { running, maxChars = 1900 } = {}) {
  const picked = [];
  let len = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = clean(lines[i]).slice(0, 240);
    if (!line) continue;
    if (len + line.length + 1 > maxChars) break;
    picked.unshift(line);
    len += line.length + 1;
  }
  const body = picked.length ? picked.join('\n') : 'No console output yet.';
  return new EmbedBuilder()
    .setTitle('🖥️ Live console')
    .setDescription('```\n' + body + '\n```')
    .setColor(running ? 0x57f287 : 0x99aab5)
    .setFooter({ text: running ? 'server RUNNING' : 'server STOPPED' })
    .setTimestamp();
}

// One message, edited in place. Never sends a new message unless the old one
// was deleted or the channel changed, so it cannot spam the channel.
export function createConsolePanel({ client, config, controller, state, ring, logger = console }) {
  const cfg = config.console;
  let timer = null;
  let busy = false;
  let lastKey = null;

  async function channel() {
    const id = config.channels.console;
    if (!id) return null;
    try {
      const ch = await client.channels.fetch(id);
      return ch?.isTextBased?.() ? ch : null;
    } catch {
      return null;
    }
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const ch = await channel();
      if (!ch) return;
      const running = controller.isRunning();
      const lines = ring.tail(cfg.lines);
      const key = (running ? '1' : '0') + '\n' + lines.join('\n');
      if (key === lastKey) return;
      lastKey = key;
      const payload = { embeds: [consoleEmbed(lines, { running })] };

      const id = state.get('consoleMessageId');
      if (id) {
        try {
          const msg = await ch.messages.fetch(id);
          await msg.edit(payload);
          return;
        } catch { /* message deleted; post a fresh one */ }
      }
      const sent = await ch.send(payload);
      state.set('consoleMessageId', sent.id);
    } catch (e) {
      logger.error?.('console panel: ' + e.message);
    } finally {
      busy = false;
    }
  }

  return {
    refresh,
    start() {
      refresh().catch(() => {});
      timer = setInterval(() => refresh().catch(() => {}), cfg.seconds * 1000);
      timer.unref?.();
    },
    stop() { clearInterval(timer); },
  };
}
