import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

export function createAudit({ serverDir, logger = console, sink = null }) {
  const file = path.join(serverDir, 'logs', 'audit.log');
  return {
    file,
    async record(entry) {
      const full = { t: new Date().toISOString(), ...entry };
      const line = JSON.stringify(full);
      try {
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, line + '\n');
      } catch (e) {
        logger.error?.('audit write failed: ' + e.message);
      }
      try { await sink?.(full); } catch { /* channel optional */ }
    },
  };
}
