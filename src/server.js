import { spawn, execFile } from 'node:child_process';
import { Rcon } from './rcon.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows: `java` is a launcher shim that spawns the real JVM as a child, so
// child.kill() alone leaks the server. Kill the whole tree instead.
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(pid), '/T', '/F']);
    else process.kill(pid, 'SIGKILL');
  } catch { /* already gone */ }
}

export function createServerController({
  config,
  spawnFn = spawn,
  rconFactory = (opts) => new Rcon(opts),
  logger = console,
  now = Date.now,
  onEvent = () => {},
}) {
  const s = config.server;
  const maxRetries = config.automation?.crashMaxRetries ?? 5;
  let state = 'STOPPED';
  let child = null;
  let rcon = null;
  let startedAt = 0;
  let startedBy = null;
  let intentionalStop = false;
  let restartTimer = null;
  let crashRetries = 0;

  function emit(type, data = {}) {
    try { onEvent(type, data); } catch (e) { logger.error?.('event handler failed: ' + e.message); }
  }

  async function connectRcon(timeoutMs = 60000) {
    const deadline = now() + timeoutMs;
    let lastErr;
    while (now() < deadline) {
      const c = rconFactory(config.rcon);
      try { await c.connect(5000); return c; }
      catch (e) { lastErr = e; await sleep(2000); }
    }
    throw lastErr || new Error('RCON timeout');
  }

  function onExit(code) {
    const unexpected = state === 'RUNNING' && !intentionalStop;
    child = null;
    rcon = null;
    state = 'STOPPED';
    if (!unexpected) {
      emit('stopped', { code });
      return;
    }
    crashRetries += 1;
    emit('crashed', { code, retry: crashRetries, maxRetries });
    if (crashRetries > maxRetries) {
      logger.error?.(`Server crashed ${crashRetries} times; giving up auto-restart.`);
      emit('crash-limit', { code, retries: crashRetries });
      return;
    }
    const delay = Math.min(5000 * 2 ** (crashRetries - 1), 120000);
    logger.error?.(`Server exited unexpectedly (${code}); auto-restart in ${delay / 1000}s (attempt ${crashRetries}/${maxRetries})`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start('auto').catch((e) => logger.error?.('Auto-restart failed: ' + e.message));
    }, delay);
  }

  async function start(source = 'manual') {
    if (state === 'RUNNING') return { started: false, alreadyRunning: true };
    if (state !== 'STOPPED') throw new Error('Server is ' + state);
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (source === 'manual') crashRetries = 0;

    // Attach to a server that is already up rather than launching a second one.
    const probe = rconFactory(config.rcon);
    try {
      await probe.connect(2000);
      rcon = probe;
      state = 'RUNNING';
      startedAt = now();
      startedBy = source;
      emit('started', { alreadyRunning: true });
      return { started: false, alreadyRunning: true };
    } catch { /* not running, launch below */ }

    state = 'STARTING';
    intentionalStop = false;
    try {
      child = spawnFn(
        s.javaPath,
        ['-Xms' + s.minHeap, '-Xmx' + s.maxHeap, ...s.flags, '-jar', s.jar, 'nogui'],
        { cwd: s.dir, windowsHide: true, stdio: 'ignore' },
      );
      child.on('exit', onExit);
      rcon = await connectRcon();
    } catch (e) {
      killTree(child?.pid);
      child = null;
      rcon = null;
      state = 'STOPPED';
      throw e;
    }

    state = 'RUNNING';
    startedAt = now();
    startedBy = source;
    // Only reset crash backoff once the server has stayed up a while.
    const t = setTimeout(() => { crashRetries = 0; }, 300000);
    t.unref?.();
    emit('started', { alreadyRunning: false });
    return { started: true };
  }

  async function stop(timeoutMs = 60000) {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (state !== 'RUNNING' && state !== 'STARTING') return { stopped: false };
    intentionalStop = true;
    crashRetries = 0;
    state = 'STOPPING';
    const attached = !child;
    try { await rcon?.send('stop', 10000); } catch { /* fall through to kill */ }
    if (attached) await rcon?.waitClose?.(timeoutMs);
    const deadline = now() + timeoutMs;
    while (child && now() < deadline) await sleep(500);
    if (child) killTree(child.pid);
    child = null;
    rcon = null;
    state = 'STOPPED';
    emit('stopped', { intentional: true });
    return { stopped: true };
  }

  async function restart() {
    await stop();
    return start('manual');
  }

  async function runCommand(cmd) {
    if (state !== 'RUNNING' || !rcon) throw new Error('Server not running');
    return rcon.send(cmd);
  }

  return {
    get state() { return state; },
    get startedAt() { return startedAt; },
    get startedBy() { return startedBy; },
    start,
    stop,
    restart,
    runCommand,
    isRunning: () => state === 'RUNNING',
    isBusy: () => state === 'STARTING' || state === 'STOPPING',
    getRcon: () => rcon,
    getPid: () => child?.pid ?? null,
    getUptimeMs: () => (startedAt ? now() - startedAt : 0),
  };
}
