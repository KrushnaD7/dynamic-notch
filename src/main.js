// Dynamic Island for Windows — main process.
// Owns the overlay window, the tray, the local event server (Claude Code hooks, status line,
// generic activities), the native helper (media, focus, audio levels) and the feature stores
// (permissions, usage, deploys, shelf, lyrics, daily recap).
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const { SessionStore } = require('./sessions');
const { startServer } = require('./server');
const { PermissionBroker } = require('./permissions');
const { UsageStore, listAccounts } = require('./usage');
const { DeployWatcher } = require('./deploys');
const { Recap, startOfDay } = require('./recap');
const { openClaude } = require('./launcher');
const { Shelf } = require('./shelf');
const { Lyrics } = require('./lyrics');

const WIN_W = 560;
const WIN_H = 520;
const ROOT = path.join(__dirname, '..');
const CAPTURE = process.argv.find((a) => a.startsWith('--capture='));

// Screenshot runs use a throwaway data folder: they never touch your settings, shelf or recap,
// and can run while the real island is open.
if (CAPTURE) app.setPath('userData', path.join(require('os').tmpdir(), `island-capture-${process.pid}`));
if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ settings

const dataFile = (name) => path.join(app.getPath('userData'), name);
let settings = {
  sounds: true, hideInFullscreen: true,
  speak: true, voice: 'Microsoft Ravi - English (India)',
  lyrics: true, visualizer: true, glow: true,
  recapAt: '22:30', lastRecapDay: 0,
  tab: 'now',
};
function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(dataFile('island-settings.json'), 'utf8')) }; } catch {}
}
function saveSettings() {
  if (CAPTURE) return; // test runs must not change the real island
  try { fs.writeFileSync(dataFile('island-settings.json'), JSON.stringify(settings, null, 2)); } catch {}
}
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  send('settings', settings);
  if (key === 'visualizer') helperSend({ cmd: 'visualizer', on: !!value });
  refreshTray();
}

// ------------------------------------------------------------------ window

let win = null;
let tray = null;
let hiddenByUser = false;
let fullscreenApp = false;

// The island sits centred near the top of the window, so the window position is the island position.
// settings.position = { x, y } of the window once the user has dragged it; null = home (top centre).
const PANEL_W = 420;
const SIDE_SLACK = (WIN_W - PANEL_W) / 2;  // window may hang off-screen by its transparent margin

function homePosition() {
  const { bounds } = screen.getPrimaryDisplay();
  return { x: Math.round(bounds.x + (bounds.width - WIN_W) / 2), y: bounds.y };
}

const ISLAND_TOP = 8;  // px from the window top to the pill (renderer/style.css #island top)

// Where the window may rest: the expanded panel must fit on screen.
function clampPosition({ x, y }) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + WIN_W / 2), y: Math.round(y + 20) });
  const b = display.bounds, wa = display.workArea;
  const cx = Math.min(Math.max(x, b.x - SIDE_SLACK), b.x + b.width - WIN_W + SIDE_SLACK);
  const maxY = Math.max(b.y, wa.y + wa.height - WIN_H);
  const cy = Math.min(Math.max(y, b.y), maxY);
  return { x: Math.round(cx), y: Math.round(cy), display };
}

// Where the window may go while dragging: far enough for the pill itself to touch every edge.
function dragClamp({ x, y }, pill) {
  const display = screen.getDisplayNearestPoint({ x: Math.round(x + WIN_W / 2), y: Math.round(y + 20) });
  const b = display.bounds, wa = display.workArea;
  const side = (WIN_W - pill.w) / 2;
  const cx = Math.min(Math.max(x, b.x - side), b.x + b.width - WIN_W + side);
  const cy = Math.min(Math.max(y, b.y), wa.y + wa.height - ISLAND_TOP - pill.h);
  return { x: Math.round(cx), y: Math.round(cy), display };
}

function placeWindow() {
  if (!win) return;
  const pos = settings.position ? clampPosition(settings.position) : homePosition();
  win.setBounds({ x: pos.x, y: pos.y, width: WIN_W, height: WIN_H });
}

let glide = null;
function glideTo({ x, y }, ms = 340) {
  if (!win) return;
  clearInterval(glide);
  const [sx, sy] = win.getPosition();
  const t0 = Date.now();
  glide = setInterval(() => {
    if (!win) { clearInterval(glide); return; }
    const t = Math.min(1, (Date.now() - t0) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    win.setBounds({ x: Math.round(sx + (x - sx) * e), y: Math.round(sy + (y - sy) * e), width: WIN_W, height: WIN_H });
    if (t >= 1) { clearInterval(glide); glide = null; }
  }, 16);
}

function goHome() {
  settings.position = null;
  saveSettings();
  glideTo(homePosition());
  refreshTray();
}

// An edge only counts once the pill has been away from it during this drag, so a drag that
// starts at home (touching the top) can still slide sideways along the top.
const EDGE_ARM = 40;
let dragOrigin = null;
function dragStart() {
  if (!win) return;
  clearInterval(glide); glide = null;
  const [x, y] = win.getPosition();
  dragOrigin = { x, y, armed: { left: false, right: false, top: false, bottom: false } };
}
function dragMove(dx, dy, pill) {
  if (!win || !dragOrigin) return;
  const pos = dragClamp({ x: dragOrigin.x + dx, y: dragOrigin.y + dy }, pill);
  win.setBounds({ x: pos.x, y: pos.y, width: WIN_W, height: WIN_H });

  const b = pos.display.bounds, wa = pos.display.workArea;
  const left = pos.x + (WIN_W - pill.w) / 2;
  const top = pos.y + ISLAND_TOP;
  const gap = {
    left: left - b.x,
    right: b.x + b.width - (left + pill.w),
    top: pos.y - b.y,
    bottom: wa.y + wa.height - (top + pill.h),
  };
  for (const edge of Object.keys(gap)) {
    if (gap[edge] > EDGE_ARM) dragOrigin.armed[edge] = true;
    if (dragOrigin.armed[edge] && gap[edge] <= 2) {
      // Bumped an edge: drop it and send it home.
      dragOrigin = null;
      send('drag-cancel');
      goHome();
      return;
    }
  }
}
function dragEnd() {
  if (!win || !dragOrigin) return;
  dragOrigin = null;
  const [wx, wy] = win.getPosition();
  const { x, y, display } = clampPosition({ x: wx, y: wy });
  const b = display.bounds;
  const offCentre = Math.abs(x + WIN_W / 2 - (b.x + b.width / 2));
  // Dropped near the top centre: snap home. Otherwise settle where the panel still fits.
  if (display.id === screen.getPrimaryDisplay().id && offCentre < 48 && y - b.y < 40) { goHome(); return; }
  settings.position = { x, y: y - b.y < 24 ? b.y : y };
  saveSettings();
  glideTo(settings.position, 220);
  refreshTray();
}

function createWindow() {
  win = new BrowserWindow({
    width: WIN_W, height: WIN_H,
    frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: false, show: false, focusable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  placeWindow();
  win.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    win.showInactive();
    pushAll();
    if (CAPTURE) {
      require('./dev-capture')
        .runCapture({ win, store, send, broker, usage, shelf, recap, pushAll, drag: { dragStart, dragMove, dragEnd }, dir: CAPTURE.slice('--capture='.length) })
        .catch((e) => console.error('[capture]', e))
        .finally(() => app.quit());
    }
  });
  win.on('closed', () => { win = null; });

  screen.on('display-metrics-changed', placeWindow);
  screen.on('display-added', placeWindow);
  screen.on('display-removed', placeWindow);
  // Other topmost windows (taskbar, games) can climb above us; re-assert now and then.
  setInterval(() => { if (win && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver'); }, 15000);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function updateVisibility() {
  if (!win) return;
  const urgent = store.list().some((s) => s.state === 'attention');
  const shouldShow = !hiddenByUser && (!fullscreenApp || !settings.hideInFullscreen || urgent);
  if (shouldShow && !win.isVisible()) win.showInactive();
  if (!shouldShow && win.isVisible()) win.hide();
}

// ------------------------------------------------------------------ native helper

let helper = null;
let helperRestarts = 0;
let media = null;
const art = { key: null, dataUrl: null };

function startHelper() {
  const script = path.join(ROOT, 'helper', 'native_helper.py');
  helper = spawn('python', ['-u', '-I', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onHelperMessage(line);
    }
  });
  helper.stderr.setEncoding('utf8');
  helper.stderr.on('data', (d) => console.error('[helper]', d.trim()));
  helper.on('exit', (code) => {
    helper = null;
    if (quitting) return;
    console.error(`[helper] exited (${code}); restarting`);
    const delay = Math.min(30000, 1000 * 2 ** helperRestarts++);
    setTimeout(startHelper, delay);
  });
  helper.on('error', (e) => console.error('[helper] failed to start:', e.message));
  helperSend({ cmd: 'visualizer', on: !!settings.visualizer });
}

// While the left button is held anywhere (maybe dragging a file from Explorer), watch the cursor:
// over the pill, stop ignoring the mouse so Windows delivers the drop to us. The window normally
// ignores the mouse, and an ignoring window can't be a drop target.
let islandRect = null;
let dragWatch = null;
let forcedInteractive = false;
function watchDragOver() {
  clearInterval(dragWatch);
  dragWatch = setInterval(() => {
    if (!win || !islandRect || forcedInteractive) return;
    const c = screen.getCursorScreenPoint();
    const [wx, wy] = win.getPosition();
    const pad = 12;
    const r = islandRect;
    if (c.x >= wx + r.x - pad && c.x <= wx + r.x + r.w + pad && c.y >= wy + r.y - pad && c.y <= wy + r.y + r.h + pad) {
      forcedInteractive = true;
      win.setIgnoreMouseEvents(false);
    }
  }, 60);
}
function stopDragWatch() {
  clearInterval(dragWatch);
  dragWatch = null;
  if (forcedInteractive) { forcedInteractive = false; send('pointer-release'); }
}

function helperSend(obj) {
  if (helper && helper.stdin.writable) helper.stdin.write(JSON.stringify(obj) + '\n');
}

function onHelperMessage(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  helperRestarts = 0;
  switch (msg.type) {
    case 'media':
      media = msg.data ? { ...msg.data, receivedAt: Date.now() } : null;
      send('media', media);
      onTrack(media);
      break;
    case 'art':
      art.key = msg.key; art.dataUrl = msg.dataUrl;
      send('art', art);
      break;
    case 'levels':
      send('levels', msg.v);
      break;
    case 'resolved':
      store.setPid(msg.id, msg.claudePid);
      break;
    case 'fullscreen':
      fullscreenApp = !!msg.value;
      updateVisibility();
      break;
    case 'ctrl':
      send('ctrl', !!msg.down);
      break;
    case 'lbutton':
      if (msg.down) watchDragOver(); else stopDragWatch();
      break;
    case 'log':
      console.log('[helper]', msg.msg);
      break;
  }
}

// Track changes: fetch lyrics, and count a song for the recap once it has played 30 s.
let trackKey = null;
let songTimer = null;
const lyricsSent = { key: null, lines: null };
function onTrack(m) {
  const key = m ? m.artKey : null;
  if (key === trackKey) {
    if (m && !m.playing) { clearTimeout(songTimer); songTimer = null; }
    else if (m && m.playing && !songTimer && countedKey !== key) armSongTimer(m);
    return;
  }
  trackKey = key;
  clearTimeout(songTimer); songTimer = null;
  lyricsSent.key = key; lyricsSent.lines = null;
  send('lyrics', { key, lines: null });
  if (!m || !m.title) return;
  if (m.playing) armSongTimer(m);
  if (settings.lyrics && lyrics) {
    lyrics.find({ title: m.title, artist: m.artist, album: m.album, duration: m.duration }).then((lines) => {
      if (trackKey !== key) return;
      lyricsSent.lines = lines;
      send('lyrics', { key, lines });
    });
  }
}
let countedKey = null;
function armSongTimer(m) {
  const key = m.artKey;
  songTimer = setTimeout(() => {
    songTimer = null;
    if (trackKey === key && countedKey !== key) { countedKey = key; recap && recap.song(m); }
  }, 30000);
}

// ------------------------------------------------------------------ stores

const store = new SessionStore({
  onChange: () => { send('sessions', store.list()); updateVisibility(); },
  // Session updates are batched; flush them first so the island knows the session the toast is about.
  onToast: (toast) => { send('sessions', store.list()); send('toast', toast); },
  resolvePid: (id, hookParentPid) => helperSend({ cmd: 'resolve', id, pid: hookParentPid }),
  onTurn: (t) => { if (recap) { recap.turn(t); pushLauncher(); } },
});

const broker = new PermissionBroker({ onChange: () => send('permissions', broker.list()) });

// Created once the app is ready (they need the user-data folder).
let usage = null;
let deploys = null;
let recap = null;
let shelf = null;
let lyrics = null;

function initStores() {
  usage = new UsageStore({
    file: dataFile('usage.json'),
    onChange: () => { send('usage', usageView()); },
    onWarn: ({ account, window: w, pct, resetsAt, best }) => {
      const resets = resetsAt ? new Date(resetsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
      send('toast', {
        kind: 'usage', sessionId: null, project: account, account,
        title: `${account} has used ${Math.round(pct)}% of its ${w} limit`,
        subtitle: [resets && `Resets ${resets}`, best && `${best} has more room`].filter(Boolean).join(' · '),
        text: '', at: Date.now(),
      });
    },
  });
  recap = new Recap({ file: dataFile('activity.jsonl') });
  shelf = new Shelf({ file: dataFile('shelf.json'), onChange: () => send('shelf', shelf.list()) });
  shelf.loadIcons().then(() => send('shelf', shelf.list()));
  lyrics = new Lyrics({ file: dataFile('lyrics-cache.json') });
  deploys = new DeployWatcher({ file: dataFile('deploys-announced.json'), store, onFinish: (d) => recap.deploy(d) });
}

function usageView() {
  return { accounts: usage.list(), best: usage.bestAccount() };
}

function pushLauncher() {
  if (!recap || !usage) return;
  const fromSessions = store.list().filter((s) => s.kind === 'claude' && s.cwd && s.interactive !== false)
    .map((s) => ({ cwd: s.cwd, project: s.project, at: s.updatedAt, account: s.account }));
  const seen = new Set();
  const recent = [...fromSessions, ...recap.recentProjects(10)].filter((p) => {
    const k = p.cwd.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 8);
  send('launcher', { accounts: listAccounts(), recent });
}

function pushAll() {
  send('settings', settings);
  send('sessions', store.list());
  send('permissions', broker.list());
  send('media', media);
  if (art.key) send('art', art);
  if (lyricsSent.key) send('lyrics', lyricsSent);
  if (usage) send('usage', usageView());
  if (shelf) send('shelf', shelf.list());
  if (recap) send('recap', recap.summary());
  pushLauncher();
}

// Nightly recap card (once a day, after settings.recapAt, if Claude did anything).
function checkRecapTime() {
  if (!recap) return;
  const [h, m] = String(settings.recapAt || '22:30').split(':').map(Number);
  const now = new Date();
  const today = startOfDay();
  if (settings.lastRecapDay === today) return;
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + (m || 0)) return;
  const sum = recap.summary();
  settings.lastRecapDay = today;
  saveSettings();
  if (sum.tasks || sum.songs) send('toast', { kind: 'recap', sessionId: null, title: 'Your day with Claude', summary: sum, at: Date.now() });
}

// ------------------------------------------------------------------ server handlers

// Events after which an open permission question is no longer open (answered in the terminal).
const RELEASES_PERMISSION = new Set(['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'UserPromptSubmit', 'Stop', 'SessionEnd']);

const handlers = {
  state: () => ({ sessions: store.list(), permissions: broker.list(), usage: usage && usageView() }),
  claude: (payload) => {
    if (RELEASES_PERMISSION.has(payload.hook_event_name)) broker.releaseSession(payload.session_id);
    const cmd = payload.tool_input && payload.tool_input.command;
    if (payload.hook_event_name === 'PostToolUse' && typeof cmd === 'string' && /\bgit\s+push\b/.test(cmd) && deploys) deploys.nudge();
    store.handleClaude(payload);
    if (payload.hook_event_name === 'SessionStart' || payload.hook_event_name === 'SessionEnd') pushLauncher();
  },
  permission: (payload, res) => {
    store.handleClaude(payload);
    broker.add(payload, res);
  },
  status: (payload) => { if (usage) usage.update(payload); },
  activity: (payload) => store.handleActivity(payload),
  shelf: (payload) => { if (shelf) shelf.add(payload.paths); },
};

// ------------------------------------------------------------------ tray

function trayIcon() {
  const img = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon.png'));
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}

let voices = [];
function buildTrayMenu() {
  const toggle = (label, key) => ({ label, type: 'checkbox', checked: !!settings[key], click: (i) => setSetting(key, i.checked) });
  const voiceMenu = voices.length
    ? voices.map((v) => ({ label: v, type: 'radio', checked: settings.voice === v, click: () => { setSetting('voice', v); send('speak-test', null); } }))
    : [{ label: '(loading voices…)', enabled: false }];
  return Menu.buildFromTemplate([
    { label: 'Dynamic Island', enabled: false },
    { type: 'separator' },
    { label: hiddenByUser ? 'Show island' : 'Hide island', click: () => { hiddenByUser = !hiddenByUser; updateVisibility(); refreshTray(); } },
    { label: 'Move back to top centre', enabled: !!settings.position, click: () => goHome() },
    { label: "Show today's recap", click: () => { if (recap) send('toast', { kind: 'recap', sessionId: null, title: 'Your day so far', summary: recap.summary(), at: Date.now() }); } },
    { label: 'Test: show a "done" alert', click: () => store.demo() },
    { type: 'separator' },
    toggle('Speak when Claude finishes', 'speak'),
    { label: 'Voice', submenu: voiceMenu },
    toggle('Sounds', 'sounds'),
    { type: 'separator' },
    toggle('Live lyrics', 'lyrics'),
    toggle('Beat visualizer (listens to your speakers)', 'visualizer'),
    toggle('Album colour glow', 'glow'),
    { type: 'separator' },
    { label: 'Hide over full-screen apps', type: 'checkbox', checked: settings.hideInFullscreen, click: (i) => { setSetting('hideInFullscreen', i.checked); updateVisibility(); } },
    { label: 'Start with Windows', type: 'checkbox', checked: fs.existsSync(startupShortcut()), click: (i) => setStartWithWindows(i.checked) },
    { type: 'separator' },
    { label: 'Clear finished Claude sessions', click: () => store.clearIdle() },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

// "Start with Windows" = a shortcut to Start Island.vbs in the user's Startup folder
// (visible and switchable in Task Manager > Startup apps).
const startupShortcut = () => path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Dynamic Island.lnk');

function setStartWithWindows(on) {
  const lnk = startupShortcut();
  if (!on) { try { fs.unlinkSync(lnk); } catch {} return; }
  const q = (s) => `'${s.replace(/'/g, "''")}'`;
  const ps = [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)})`,
    `$s.TargetPath = 'wscript.exe'`,
    `$s.Arguments = ${q(`"${path.join(ROOT, 'Start Island.vbs')}"`)}`,
    `$s.WorkingDirectory = ${q(ROOT)}`,
    `$s.IconLocation = ${q(path.join(ROOT, 'assets', 'icon.ico'))}`,
    `$s.Save()`,
  ].join('; ');
  spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true })
    .on('exit', () => refreshTray());
}

function refreshTray() { if (tray) tray.setContextMenu(buildTrayMenu()); }

function createTray() {
  tray = new Tray(trayIcon());
  tray.setToolTip('Dynamic Island');
  refreshTray();
  tray.on('click', () => { hiddenByUser = !hiddenByUser; updateVisibility(); refreshTray(); });
}

// ------------------------------------------------------------------ IPC from the island

ipcMain.on('interactive', (_e, on) => {
  if (!win) return;
  if (on) win.setIgnoreMouseEvents(false);
  else win.setIgnoreMouseEvents(true, { forward: true });
});
ipcMain.on('media', (_e, cmd) => {
  if (typeof cmd === 'string') helperSend({ cmd });
  else if (cmd && cmd.cmd === 'seek') helperSend({ cmd: 'seek', seconds: Number(cmd.seconds) || 0 });
});
ipcMain.on('focus-session', (_e, id) => {
  const s = store.get(id);
  if (!s) return;
  if (s.url) shell.openExternal(s.url);           // deploys: open the build log
  else if (s.pid) helperSend({ cmd: 'focus', pid: s.pid });
});
ipcMain.on('dismiss-session', (_e, id) => store.dismiss(id));
ipcMain.on('permission', (_e, { id, choice }) => broker.decide(String(id), choice));
ipcMain.on('launch', (_e, { account, cwd }) => openClaude({ account, cwd }));
ipcMain.on('open-folder', (_e, dir) => { if (typeof dir === 'string' && fs.existsSync(dir)) shell.openPath(dir); });
ipcMain.on('shelf', (e, { op, paths, path: p }) => {
  if (!shelf) return;
  if (op === 'add') shelf.add(paths);
  else if (op === 'remove') shelf.remove(p);
  else if (op === 'open') shelf.open(p);
  else if (op === 'reveal') shelf.reveal(p);
  else if (op === 'clear') shelf.clear();
  else if (op === 'drag') shelf.startDrag(e.sender, paths);
});
ipcMain.on('panel-opened', () => { if (recap) send('recap', recap.summary()); if (usage) send('usage', usageView()); pushLauncher(); });
ipcMain.on('set-setting', (_e, { key, value }) => { if (['tab'].includes(key)) { settings[key] = value; saveSettings(); } });
ipcMain.on('island-rect', (_e, r) => { if (r && typeof r.w === 'number') islandRect = r; });
ipcMain.on('voices', (_e, list) => { voices = Array.isArray(list) ? list.slice(0, 30) : []; refreshTray(); });
ipcMain.on('drag-start', () => dragStart());
ipcMain.on('drag-move', (_e, d) => dragMove(Number(d.dx) || 0, Number(d.dy) || 0,
  { w: Math.max(40, Number(d.w) || 160), h: Math.max(16, Number(d.h) || 34) }));
ipcMain.on('drag-end', () => dragEnd());

// ------------------------------------------------------------------ lifecycle

let quitting = false;
app.on('before-quit', () => {
  quitting = true;
  if (helper) helper.kill();
});
app.on('second-instance', () => { hiddenByUser = false; updateVisibility(); refreshTray(); });
app.on('window-all-closed', (e) => e.preventDefault());

app.whenReady().then(() => {
  app.setAppUserModelId('DynamicIsland');
  loadSettings();
  initStores();
  createWindow();
  createTray();
  if (!CAPTURE) {
    startHelper();
    startServer(handlers).catch((e) => console.error('[server]', e.message));
    deploys.start();
    setInterval(checkRecapTime, 60 * 1000);
  }
  setInterval(() => store.sweep(), 10000);
});
