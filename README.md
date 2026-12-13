# Minecraft Discord Bot

Slash-command control, monitoring, backups and automation for a Paper server, driven from Discord.

The bot owns the server process: it can start it, stop it, attach to one that is already running, tail its log, back up and restore the world, and keep Discord panels up to date. It talks to the game over RCON.

## Requirements

- Node.js 20+ (ESM, built-in `fetch`, `--env-file`, `node:test`)
- Java + the Paper jar already in `SERVER_DIR`
- RCON enabled in `server.properties`:
  ```properties
  enable-rcon=true
  rcon.port=25575
  rcon.password=<same as RCON_PASSWORD>
  ```
- Windows for `tar.exe` backups, `tasklist` Java RSS readings and `taskkill /T` process-tree kills. Other platforms fall back to `SIGKILL`, but the Windows-only metrics will report themselves unavailable.

## Setup

1. Create a Discord application at <https://discord.com/developers/applications>, open **Bot** and copy the token. No privileged intents are needed.
2. Invite the bot with the `bot` and `applications.commands` scopes.
3. Copy `.env.example` to `.env` and fill in the required values:
   - `DISCORD_TOKEN`
   - `DISCORD_CLIENT_ID` (General Information tab)
   - `ADMIN_IDS` — your Discord user ID (right-click your name → *Copy User ID*; enable Developer Mode). This is both the required field and the owner list.
   - `RCON_PASSWORD` — must match `rcon.password`
   - Optional: `OWNER_IDS` overrides `ADMIN_IDS` when set; `GUILD_ID` registers commands instantly in one server while testing; `ADMIN_ROLE_IDS`, `MODERATOR_ROLE_IDS`, `VIEWER_ROLE_IDS`
4. Install dependencies:
   ```powershell
   cd E:\minecarft-bot
   npm install
   ```
5. Restart the Minecraft server once so RCON takes effect (or start it later with `/start`).
6. Start the bot:
   ```powershell
   npm start
   ```

`npm start` runs `node --env-file=.env src/index.js`.

If the bot already owns the server, do **not** also run `start.bat` — you will get two servers competing for port 25565.

## Permissions

Access is decided from Discord IDs only. Usernames are never used for authorization.

| Level | Granted by | Can |
|---|---|---|
| Owner | `ADMIN_IDS` / `OWNER_IDS` | Everything |
| Admin | `ADMIN_ROLE_IDS` | Server lifecycle, whitelist, difficulty, seed, backups, restore |
| Moderator | `MODERATOR_ROLE_IDS` | `/ban`, `/unban`, `/kick` |
| Viewer | `VIEWER_ROLE_IDS` | Read-only commands |
| Public | everyone | `/help`; read-only commands only while no roles are configured |

If any role list is configured, read-only commands stop being public — grant `VIEWER_ROLE_IDS` to whoever should see `/status`, `/tps`, etc.

## Commands

### Server

| Command | Does | Level |
|---|---|---|
| `/start` | Launch the server, or attach if it is already up | admin |
| `/stop` | Graceful stop — **confirmation button** | admin |
| `/restart` | Stop then start — **confirmation button** | admin |
| `/say <message>` | Broadcast in-game | admin |
| `/whitelist add\|remove <player>` / `/whitelist list` | Manage the whitelist | admin |
| `/difficulty <peaceful\|easy\|normal\|hard>` | Change difficulty | admin |
| `/seed` | World seed | admin |
| `/serverinfo` | Software, address, heap, world directory | viewer |
| `/health` | State, TPS, MSPT, RAM, disk (healthy at TPS ≥ 18) | viewer |
| `/status` | State, uptime, players, TPS | viewer |

### Players

| Command | Does | Level |
|---|---|---|
| `/players` | Online players | viewer |
| `/player <name>` | Known/online/playtime/whitelist/OP/ban status | viewer |
| `/playtime <name>` | Player info including recorded playtime | viewer |
| `/topplayers` | Playtime leaderboard (top 15) | viewer |
| `/seen <name>` | Last join/leave found in retained logs | viewer |
| `/ban <name> [reason]` | Ban | moderator |
| `/unban <name>` | Pardon | moderator |
| `/kick <name> [reason]` | Kick | moderator |

Playtime comes from the world's `stats/*.json`; a player with no stats shows "no stats".

### Monitoring

`/performance` `/tps` `/memory` `/cpu` `/disk` `/ping` `/chunks` `/entities`

Honesty about measurements:

- TPS and MSPT come from Paper's `tps` / `mspt` RCON commands.
- CPU, system RAM and disk come from the host OS.
- "Java RSS" comes from `tasklist` — the real process, not an estimate.
- `/ping` is TCP latency to the server port, not in-game player ping.
- `/chunks` and `/entities` report **unavailable** — Paper has no RCON-readable count. Install a stats plugin to enable them; the bot will not guess.

### Backups

| Command | Does | Level |
|---|---|---|
| `/backup create` | `save-off` → `save-all flush` → zip → `save-on`, with SHA-256 + integrity re-read | admin |
| `/backups` | Paginated list with size and kind (10 per page, 3-minute buttons) | admin |
| `/backup info <id>` | Metadata + live integrity check | admin |
| `/backup delete <id>` | Delete — **confirmation button** | admin |
| `/restore <id>` | Verify → stop → safety backup → move old world aside → extract → restart — **confirmation button** | admin |

<<<<<<< Updated upstream
Backups live in `BACKUP_DIR` , outside the world directory. The world is never overwritten in place: the old directory is renamed to `world.pre-restore-<timestamp>` and a safety backup is taken first. Restore aborts if the archive's SHA-256 or tar listing fails.
=======
Backups are `world-YYYYMMDD-HHMMSS.zip` plus a `.meta.json`, stored in `BACKUP_DIR` (default `SERVER_DIR\backups`), outside the world directory. `BACKUP_KEEP` (default 10) prunes the oldest after a successful create.

Restore never overwrites the world in place: the current directory is renamed to `world.pre-restore-<timestamp>` and a safety backup is taken first. Restore aborts if the archive's SHA-256 or tar listing fails, and rolls the old world back if extraction fails.
>>>>>>> Stashed changes

### Logs / help

| Command | Does | Level |
|---|---|---|
| `/logs [lines] [filter]` | Tail `logs/latest.log` (default 20, max 50), optional text filter | viewer |
| `/help` | Command list | public |

## Server panel

Set `PANEL_CHANNEL_ID` (falls back to `MONITOR_CHANNEL_ID`, then the console/log channel). The bot keeps one message there and refreshes it every `PANEL_SECONDS` (default 15, clamped 10–300).

- Shows status + uptime, online player count and names, TPS, MSPT, system RAM, Java RSS, disk free and the last backup.
- **Refresh / Players / Performance / Backups** buttons reply ephemerally.
- **Start / Restart / Stop** are admin-gated and re-checked on every click. Stop and Restart ask Confirm/Cancel.
- Button state updates on each refresh: Start is disabled while running; Restart/Stop while stopped.
- If `PANEL_CHANNEL_ID` is the same channel as `MONITOR_CHANNEL_ID`, the older periodic dashboard is suppressed there so you don't get two messages.

## Live console panel

Set `CONSOLE_CHANNEL_ID` (falls back to `LOG_CHANNEL_ID`). The bot keeps **one** message and edits it in place every `CONSOLE_SECONDS` (default 6, clamped 5–60) with the last `CONSOLE_LINES` lines (default 18, clamped 5–40) of `logs/latest.log`.

Color codes are stripped, long lines are trimmed, and the embed turns red/grey when the server stops. No new message is sent unless the old one was deleted, so it cannot spam the channel. The in-memory ring is shared with the log watcher — it never re-reads the whole log on every refresh.

## Automation (`.env`)

All values are disabled at `0`/blank.

| Variable | Effect |
|---|---|
| `AUTOBACKUP_MINUTES` | Create an auto backup on this interval while running |
| `RESTART_EVERY_MINUTES` | Scheduled restart |
| `ANNOUNCE_EVERY_MINUTES` + `ANNOUNCE_MESSAGE` | Recurring Discord announcement in `ANNOUNCE_CHANNEL_ID` |
| `DASHBOARD_MINUTES` | Update the dashboard embed in `MONITOR_CHANNEL_ID` (default 5; edits one message, no spam) |
| `CONSOLE_SECONDS` / `CONSOLE_LINES` | Live console refresh interval / line count |
| `PANEL_SECONDS` | Server panel auto-refresh interval (min 10) |
| `IDLE_SHUTDOWN_MINUTES` | Stop after this long with zero players |
| `DISK_FREE_ALERT_GB` | Warn when free disk drops below this |
| `RAM_ALERT_PERCENT` | Warn when system RAM use exceeds this |
| `CRASH_MAX_RETRIES` | Max automatic restarts before giving up (default 5) |
| `AUTOMATION_CONFIG` | State file path (default `SERVER_DIR\bot\state.json`) |

The scheduler ticks every 30 seconds. Schedules and alert timestamps persist in the state file, so bot restarts do not reset them. Disk/RAM alerts fire at most once per hour.

Crash handling: an unexpected JVM exit triggers backoff restarts (5s, 10s, 20s, … capped at 120s), resets after 5 minutes of stability, and stops after `CRASH_MAX_RETRIES` to avoid an infinite loop. Intentional stops and manual starts reset the counter.

## Channel notifications

Set any of these IDs to receive:

- `LOG_CHANNEL_ID` — bot online/offline, server start/stop/crash, player join/leave, first error per minute, first warning per 2 minutes, alerts, auto-backups
- `MONITOR_CHANNEL_ID` — periodically edited dashboard (skipped when the server panel uses the same channel)
- `ANNOUNCE_CHANNEL_ID` — scheduled announcements
- `AUDIT_CHANNEL_ID` — every command attempt (allowed or denied) with user and level

## Security notes

- Secrets live only in `.env`; nothing is logged or echoed.
- RCON commands are built from fixed strings plus validated player names (`[A-Za-z0-9_]{1,16}`) and enumerated choices. Free text (`/say`, ban reasons) has newlines and backticks stripped.
- Dangerous actions (stop, restart, restore, backup delete) require a confirmation button that only the invoking user may press, and expire after 60 seconds.
- Rate limit: 1 command / 1.5s and 20 / minute per user.
- Audit trail: `SERVER_DIR\logs\audit.log` (JSON lines) plus the optional audit channel.
- RCON listens on all interfaces because Paper has no bind option. **Never forward port 25575**; keep it blocked by the Windows firewall. The Minecraft port is 25565.
- The bot process owns the server it launches. If the bot crashes, the server keeps running orphaned; restart the bot and run `/start`, which re-attaches over RCON.

## Tests

```powershell
npm test
```

29 tests, no network required beyond localhost sockets. Covers config parsing/validation, RCON auth and failures, permissions, server lifecycle and crash retries, backup create/verify/list/restore and pruning, metrics parsing, console/panel posting and editing, UI confirmation and pagination, and log tailing — all against temp directories, never the real world.

## Autostart on login (optional)

```powershell
schtasks /create /tn "MC Bot" /tr "node --env-file=E:\minecarft-bot\.env E:\minecarft-bot\src\index.js" /sc onlogon /rl highest
```

## Project layout

```
src/
  index.js        Discord wiring, interactions, notifications, shutdown
  config.js       env parsing + JVM flags (mirrors start.bat)
  server.js       process lifecycle, attach, crash backoff, RCON commands
  rcon.js         minimal Source RCON client
  permissions.js  owner/admin/moderator/viewer checks
  commands.js     slash-command definitions + routing
  metrics.js      TPS/MSPT/CPU/RAM/disk/ping (real vs unavailable)
  players.js      online list, playtime, last-seen, leaderboard
  backup.js       create/verify/list/delete/restore
  scheduler.js    backups, restarts, announcements, alerts, dashboard
  console.js      live console embed + one-message editor
  panel.js        server panel embed, buttons, refresh loop
  logwatch.js     log tail/filter, ring buffer, join/leave/error detection
  ui.js           embeds, confirmation buttons, pagination
  state.js        atomic JSON state
  audit.js        JSON-lines audit log + optional channel sink
test/bot.test.js
.env / .env.example
```

## Troubleshooting

- **Bot exits immediately** — a required env var is missing; the message names it. Required: `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `ADMIN_IDS`, `RCON_PASSWORD`.
- **`ECONNREFUSED 127.0.0.1:25575`** — the server is not running yet or RCON is disabled; check `server.properties`.
- **Two servers / port already in use** — don't run `start.bat` while the bot owns the server.
- **Backup fails** — ensure `tar.exe` exists (Windows 10/11 ships it) and there is free disk space.
- **Restore seems stuck** — it waits up to 60s for a graceful stop, then force-kills the process tree.

## License

MIT
