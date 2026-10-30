# Dynamic Island for Windows

A black pill at the top of your screen, like the iPhone's Dynamic Island. It shows:

- **Music**: whatever is playing (Spotify, YouTube in a browser, Media Player and so on), with album art, play/pause, next, previous and a seek bar.
- **Claude Code**: every running Claude session, across all your accounts (`main`, `CSMSS-ERP`, `Tayade-Sir`).
  - **Working**: the spinning orange logo, what Claude is doing right now ("Editing app.ts") and a timer.
  - **Needs you**: a permission prompt, a question or a plan to approve. The pill glows orange, plays a ping and shows which project it is. This comes first, ahead of everything else.
  - **Done**: a card slides out saying "*project* is done · took 2m 13s" with Claude's last message and a soft chime. A green tick stays on the pill until you look.
- **Any other process**: wrap a command and the island tells you when it finishes (see below).

Hover over the pill to open the full panel. Click a Claude session (or a "done" card) to jump to its terminal.

## Setup (one time)

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

This installs everything, connects Claude Code and creates a **Dynamic Island** shortcut on your Desktop and in the Start Menu. Restart any Claude sessions that are already open, because only new sessions pick up the connection.

Right-click the tray icon for these options: hide/show, sounds, hide over full-screen apps, **Start with Windows**, a test alert and quit.

## Show any process in the island

```powershell
node scripts/island.js run "Backend build" -- npm run build
```

The island shows "Backend build" as working. When it finishes you get a done card, or a "needs you" alert if it failed.

## How it works

| Piece | What it does |
|---|---|
| `hooks/island-hook.js` | Claude Code runs it on every event (prompt sent, tool used, permission needed, finished). It forwards the event to the island on `127.0.0.1:47823`. If the island is off, it silently does nothing. |
| `src/sessions.js` | Turns those events into working / needs you / done for each session. |
| `helper/native_helper.py` | Reads Windows' "now playing" info, sends media keys, finds the terminal window behind a session and detects full-screen apps. |
| `src/main.js`, `renderer/` | The overlay window, the tray and the animations. |

Remove the Claude connection with `node scripts/hooks.js uninstall`. Your settings files are backed up as `settings.json.island-backup`.

Developer screenshots: `node_modules\electron\dist\electron.exe . --capture=<folder>` saves a PNG of every island state.
