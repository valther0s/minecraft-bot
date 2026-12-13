import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Small atomic JSON store for schedules/alerts/dashboard id so automation
// survives bot restarts. A file is enough here; no database needed.
export async function createStateStore(file) {
  let data = {};
  let saveTimer = null;
  try { data = JSON.parse(await readFile(file, 'utf8')); } catch { data = {}; }

  async function save() {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await writeFile(tmp, JSON.stringify(data, null, 2));
    await rename(tmp, file);
  }

  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; save().catch(() => {}); }, 500);
    saveTimer.unref?.();
  }

  return {
    get: (key, def) => (data[key] ?? def),
    set(key, value) { data[key] = value; scheduleSave(); },
    all: () => data,
    save,
  };
}
