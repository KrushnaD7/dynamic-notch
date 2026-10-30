# Dynamic Island for Windows

A black pill at the top of your screen, like the iPhone's Dynamic Island. When nothing is happening it shrinks to a small sliver. Hover over it to open the panel, which has four tabs: **Now · Shelf · Launch · Today**.

## What it does

**Claude Code** (all your accounts: `main`, `CSMSS-ERP`, `Tayade-Sir`)
- **Working**: the spinning orange logo, what Claude is doing right now and a timer.
- **Permission needed**: **Allow / Always / Deny** buttons right in the island. The terminal prompt still shows at the same time, and whichever you answer first wins.
- **Done**: a card plus a spoken alert: "*Flowmatic* is done, boss." Pick the voice from the tray. Background `claude -p` runs stay silent.
- **Usage meters**: 5-hour and weekly limits for each account (Launch tab). You get a warning at 80% and 95%, along with the account that has the most room left. The same numbers appear in Claude's status line.

**Music**
- Album art, play/pause/next/previous and a seek bar.
- **Live lyrics** in sync with the song (from the free LRCLIB service; only the song title and artist are sent).
- **Real beat visualizer**: the bars follow the actual sound from your speakers.
- **Album colour glow** that pulses with the bass.

**Productivity**
- **Deploy watcher**: Railway and Vercel deploys of your GitHub repos show as "Deploying…", followed by a ✅ or ❌ card. Click to open the logs. It uses your `gh` login.
- **Shelf**: drop files on the island to park them, then drag them back out into any app. You can also right-click a file → **Send to → Dynamic Island**.
- **Launch**: start Claude on any account in any recent project with one click. "most room" marks the account with the most usage left.
- **Today**: Claude busy time, tasks, top projects, longest task, songs and deploys. A recap card pops up at 22:30.

**Moving it**: drag it anywhere. Bump it into a screen edge and it flies back home. Hold **Ctrl** over it to click through to whatever is behind it.

## Setup (one time, or again after updating)

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

Then restart any Claude sessions that are already open. The tray icon (right-click) has every on/off switch.

## Show any process in the island

```powershell
node scripts/island.js run "Backend build" -- npm run build
node scripts/island.js shelf report.pdf
```

## How it works

| Piece | What it does |
|---|---|
| `hooks/island-hook.js` | Claude Code runs it on every event. For permission requests it waits for your island answer (30 min in a terminal, 45 s for background runs). |
| `hooks/island-statusline.js` | Claude's status line: forwards your usage % to the island and prints it in the terminal. |
| `src/sessions.js`, `src/permissions.js` | Session states (working / needs you / done) and open permission questions. |
| `src/usage.js`, `src/deploys.js`, `src/recap.js`, `src/shelf.js`, `src/lyrics.js`, `src/launcher.js` | One file per feature. |
| `helper/native_helper.py` | Windows media session, speaker loopback levels, terminal focus, full-screen / Ctrl / mouse detection. |
| `src/main.js`, `renderer/` | The overlay window, the tray and the animations. |

Remove the Claude connection with `node scripts/hooks.js uninstall`. Your settings files are backed up as `settings.json.island-backup`.

Developer screenshots: `node_modules\electron\dist\electron.exe . --capture=<folder>` walks through every state, using a temporary data folder.
