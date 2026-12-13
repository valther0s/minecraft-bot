# Minecraft Discord Bot

Slash-command control, monitoring, backups and automation for the Paper server at `E:\minecarft`.

## Requirements

- Node.js 20+ (built-in `--env-file`, `fetch`, ESM top-level await)
- Java + the Paper jar already in `SERVER_DIR`
- RCON enabled in `server.properties` (`enable-rcon=true`, `rcon.port`, `rcon.password`)
- Windows for `tar.exe` backups and `taskkill /T` process-tree kills (the code falls back to `SIGKILL` elsewhere, but backups and forced kills are Windows-first)

## Setup

1. **Create a Discord bot** at <https://discord.com/developers/applications> → *Bot* → copy the token. No privileged intents are needed.
2. **Invite it** with the `bot` and `applications.commands` scopes.
3. **Fill `bot/.env`** (copy `.env.example`):
   - `DISCORD_TOKEN`, `DISCORD_CLIENT_ID` (General Information tab)
   - `OWNER_IDS` — your Discord user ID (right-click your name → *Copy User ID*, Developer Mode on)
   - `GUILD_ID` — optional; registers commands instantly in one server while testing
   - Optional role IDs: `ADMIN_ROLE_IDS`, `MODERATOR_ROLE_IDS`, `VIEWER_ROLE_IDS`
   - `RCON_PASSWORD` — must match `rcon.password` in `server.properties`
4. `cd bot && npm install`
5. Restart the Minecraft server once so RCON takes effect (or just `/start` it from the bot).
6. `npm start`

If the bot is already running the server, keep using it — do **not** also run `start.bat`, or you will get two servers competing for port 25565.

## Permissions

Levels are checked from Discord IDs only. Usernames are never used for authorization.

| Level | Granted by | Can |
|---|---|---|
| Owner | `OWNER_IDS` (or legacy `ADMIN_IDS`) | Everything |
| Admin | `ADMIN_ROLE_IDS` | Server lifecycle, whitelist, difficulty, seed, backups, restore |
| Moderator | `MODERATOR_ROLE_IDS` | `/ban`, `/unban`, `/kick` |
| Viewer | `VIEWER_ROLE_IDS` | Read-only commands |
| Public | everyone | `/help`, and read-only commands *only when no roles are configured* |

If you configure any role, read-only commands stop being public — grant `VIEWER_ROLE_IDS` to whoever should see `/status`, `/tps`, etc.
`ADMIN_IDS` remains an alias for `OWNER_IDS` so existing `.env` files keep working.

## Commands

### Server (admin unless noted)

| Command | Does |
|---|---|
| `/start` | Launch the server, or attach if it is already up |
| `/stop` | Graceful stop — **confirmation button** |
| `/restart` | Stop then start — **confirmation button** |
| `/say <message>` | Broadcast in-game |
| `/whitelist add\|remove <player>` / `/whitelist list` | Manage the whitelist |
| `/difficulty <peaceful\|easy\|normal\|hard>` | Change difficulty |
| `/seed` | World seed (admin) |
| `/serverinfo` | Software, address, heap, world directory |
| `/health` | Overall health (state, TPS, MSPT, RAM, disk) |
| `/status` | State, uptime, players, TPS (public by default) |

### Players

| Command | Does | Level |
|---|---|---|
| `/players` | Online players | viewer |
| `/player <name>` | Known/online/playtime/whitelist/OP/ban status | viewer |
| `/playtime <name>` | Total recorded playtime | viewer |
| `/topplayers` | Playtime leaderboard | viewer |
| `/seen <name>` | Last join/leave found in retained logs | viewer |
| `/ban <name> [reason]` | Ban | moderator |
| `/unban <name>` | Pardon | moderator |
| `/kick <name> [reason]` | Kick | moderator |

### Monitoring

`/performance` `/tps` `/memory` `/cpu` `/disk` `/ping` `/chunks` `/entities`

Honesty about measurements:
- TPS and MSPT come from Paper's `tps` / `mspt` RCON commands.
- CPU, system RAM and disk come from the host OS.
- "Java RSS" comes from `tasklist` (the real process, not an estimate).
- `/ping` is TCP latency to the server port, not in-game player ping.
- `/chunks` and `/entities` report **unavailable** — Paper has no RCON-readable count. Install a stats plugin to enable them; the bot will not guess.

### Backups

| Command | Does |
|---|---|
| `/backup create` | `save-off` → `save-all flush` → zip → `save-on`, with SHA-256 + integrity re-read |
| `/backups` | Paginated list with size and kind |
| `/backup info <id>` | Metadata + live integrity check |
| `/backup delete <id>` | Delete — **confirmation button** |
| `/restore <id>` | Verify → stop → safety backup → move old world aside → extract → restart — **confirmation button** |

Backups live in `BACKUP_DIR` (default `E:\minecarft\backups`), outside the world directory. The world is never overwritten in place: the old directory is renamed to `world.pre-restore-<timestamp>` and a safety backup is taken first. Restore aborts if the archive's SHA-256 or tar listing fails.

### Logs / help

| Command | Does |
|---|---|
| `/logs [lines] [filter]` | Tail `logs/latest.log` (default 20, max 50), optional text filter |
| `/help` | Command list |

### Server panel (buttons)

Set `PANEL_CHANNEL_ID` (falls back to `MONITOR_CHANNEL_ID`, then the console/log channel). The bot keeps one message there and refreshes it every `PANEL_SECONDS` (default 15, min 10):

- Status + uptime, online player count and names, TPS, MSPT, system RAM, Java RSS, disk free, last backup.
- **Refresh / Players / Performance / Backups** buttons reply ephemerally (only the clicker sees them).
- **Start / Restart / Stop** are admin-gated and re-checked on every click. Stop and Restart still ask Confirm/Cancel.
- Button state is updated on each refresh: Start is disabled while running; Restart/Stop while stopped.
- If `PANEL_CHANNEL_ID` lands in the same channel as `MONITOR_CHANNEL_ID`, the old periodic dashboard is suppressed there so you don't get two messages.

### Live console panel

Set `CONSOLE_CHANNEL_ID` (falls back to `LOG_CHANNEL_ID`). The bot keeps **one** message in that channel and edits it in place every `CONSOLE_SECONDS` (default 6, min 5) with the last `CONSOLE_LINES` (default 18, max 40) lines of `logs/latest.log`. Color codes are stripped, long lines are trimmed, and the embed turns red/grey when the server stops. No new message is sent unless the old one was deleted, so it cannot spam the channel. The in-memory ring is shared with the log watcher — it never re-reads the whole log on every refresh.

## Automation (`.env`)

All values are disabled at `0`/blank.

| Variable | Effect |
|---|---|
| `AUTOBACKUP_MINUTES` | Create an auto backup on this interval while running |
| `RESTART_EVERY_MINUTES` | Scheduled restart |
| `ANNOUNCE_EVERY_MINUTES` + `ANNOUNCE_MESSAGE` | Recurring Discord announcement in `ANNOUNCE_CHANNEL_ID` |
| `DASHBOARD_MINUTES` | Update the dashboard embed in `MONITOR_CHANNEL_ID` (edits one message, no spam) |
| `CONSOLE_SECONDS` / `CONSOLE_LINES` | Live console refresh interval / line count |
| `PANEL_SECONDS` | Server panel auto-refresh interval (min 10) |
| `IDLE_SHUTDOWN_MINUTES` | Stop after this long with zero players |
| `DISK_FREE_ALERT_GB` | Warn when free disk drops below this |
| `RAM_ALERT_PERCENT` | Warn when system RAM use exceeds this |
| `CRASH_MAX_RETRIES` | Max automatic restarts before giving up (default 5) |

Schedules and alert timestamps persist in `bot/state.json`, so bot restarts do not reset them.

Crash handling: an unexpected JVM exit triggers backoff restarts (5s → 15s → 45s → 120s), resets after 5 minutes of stability, and stops after `CRASH_MAX_RETRIES` to avoid an infinite loop. Intentional stops never trigger restart.

### Channel notifications

Set any of these IDs to receive:
- `LOG_CHANNEL_ID` — startup/stop/crash, player join/leave, first error per minute, alerts, auto-backups
- `MONITOR_CHANNEL_ID` — periodically edited dashboard (skipped when the server panel uses the same channel)
- `ANNOUNCE_CHANNEL_ID` — scheduled announcements
- `AUDIT_CHANNEL_ID` — every command attempt (allowed or denied) with user and level

## Security notes

- Secrets live only in `.env`; nothing is logged or echoed.
- RCON commands are built from fixed strings plus validated player names and choice values. Free text (`/say`, ban reasons) is stripped of newlines/backticks.
- Dangerous actions (stop, restart, restore, backup delete) require a confirmation button that only the invoking user may press, and expire after 60s.
- Rate limit: 1 command / 1.5s and 20 / minute per user.
- Audit trail: `logs/audit.log` (JSON lines) plus optional `AUDIT_CHANNEL_ID`.
- RCON listens on all interfaces because Paper has no bind option. **Never forward port 25575**; keep it blocked by the Windows firewall. The Minecraft port is 25565.
- The bot process owns the server it launches. If the bot crashes, the server keeps running orphaned; restart the bot and run `/start`, which re-attaches over RCON.

## Tests

```powershell
cd bot
npm test
```

Covers config parsing/validation, RCON auth and failure, permissions, crash detection and retry limit, backup create/verify/list, and restore (including the safety backup and moved-aside world) — all against temp directories, never the real world. 16 tests, no network required except localhost sockets.

`npm start` runs with `--env-file=.env`.

## Autostart on login (optional)

```powershell
schtasks /create /tn "MC Bot" /tr "node --env-file=E:\minecarft\bot\.env E:\minecarft\bot\src\index.js" /sc onlogon /rl highest
```

## Project layout

```
bot/
  src/
    index.js        Discord wiring, interactions, notifications, shutdown
    config.js       env parsing + JVM flags (mirror start.bat)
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

- **Bot exits immediately** — a required env var is missing; the message names it.
- **`ECONNREFUSED 127.0.0.1:25575`** — server is not running yet or RCON is disabled; check `server.properties`.
- **Two servers / port already in use** — don't run `start.bat` while the bot owns the server.
- **Backup fails** — ensure `tar.exe` exists (Windows 10/11 ships it) and there is free disk space.
- **Restore seems stuck** — it waits up to 60s for a graceful stop, then force-kills the process tree.
