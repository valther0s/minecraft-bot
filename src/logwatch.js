import { readFile, stat } from 'node:fs/promises';

// Tails logs/latest.log and reports new lines. Starts from the current end so
// bot restarts do not replay history.
export function createLogWatcher({ logFile, onLine, pollMs = 3000 }) {
  let offset = 0;
  let timer = null;
  let running = false;

  async function poll() {
    if (!running) return;
    try {
      const st = await stat(logFile);
      if (st.size < offset) offset = 0;
      if (st.size > offset) {
        const buf = await readFile(logFile);
        const chunk = buf.subarray(offset, st.size).toString('utf8');
        offset = st.size;
        for (const line of chunk.replace(/\r/g, '').split('\n')) {
          if (line) onLine(line);
        }
      }
    } catch { /* file missing or rotating */ }
  }

  return {
    async start() {
      running = true;
      try { offset = (await stat(logFile)).size; } catch { offset = 0; }
      timer = setInterval(poll, pollMs);
      timer.unref?.();
    },
    stop() { running = false; clearInterval(timer); },
  };
}

// In-memory ring of recent console lines, fed by the watcher so the panel
// never re-reads (or re-parses) a large latest.log on every refresh.
export function createRing(max = 400) {
  const buf = [];
  const push = (line) => {
    if (!line) return;
    buf.push(line);
    if (buf.length > max) buf.splice(0, buf.length - max);
  };
  return {
    push,
    seed(lines) { for (const line of lines) push(line); },
    tail(n) { return buf.slice(-n); },
    clear() { buf.length = 0; },
    get length() { return buf.length; },
  };
}

export const logPatterns = {
  join: (l) => { const m = l.match(/: (\S+) joined the game/); return m ? m[1] : null; },
  leave: (l) => { const m = l.match(/: (\S+) left the game/); return m ? m[1] : null; },
  warn: (l) => /\/WARN\]/.test(l),
  error: (l) => /\/ERROR\]|Exception|Caused by:/.test(l),
};

export async function tailLines(file, n, filter) {
  try {
    const text = (await readFile(file, 'utf8')).replace(/\r/g, '');
    let lines = text.trimEnd().split('\n');
    if (filter) {
      const f = filter.toLowerCase();
      lines = lines.filter((l) => l.toLowerCase().includes(f));
    }
    return lines.slice(-n);
  } catch {
    return [];
  }
}
