// Dynamic Island for Windows — main process.
// Owns the overlay window, the tray, the local event server (Claude Code hooks + generic
// activities) and the native helper (media controls, window focus).
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const { SessionStore } = require('./sessions');
const { startServer } = require('./server');

const WIN_W = 560;
const WIN_H = 460;
const ROOT = path.join(__dirname, '..');

if (!app.requestSingleInstanceLock()) app.quit();

// ------------------------------------------------------------------ settings

const settingsFile = () => path.join(app.getPath('userData'), 'island-settings.json');
let settings = { sounds: true, hideInFullscreen: true };
function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {}
}
function saveSettings() {
  if (process.argv.some((a) => a.startsWith('--capture='))) return; // test runs must not move the real island
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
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
    const capture = process.argv.find((a) => a.startsWith('--capture='));
    if (capture) {
      require('./dev-capture')
        .runCapture({ win, store, send, drag: { dragStart, dragMove, dragEnd }, dir: capture.slice('--capture='.length) })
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
      break;
    case 'art':
      art.key = msg.key; art.dataUrl = msg.dataUrl;
      send('art', art);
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
    case 'log':
      console.log('[helper]', msg.msg);
      break;
  }
}

// ------------------------------------------------------------------ sessions

const store = new SessionStore({
  onChange: () => { send('sessions', store.list()); updateVisibility(); },
  // Session updates are batched; flush them first so the island knows the session the toast is about.
  onToast: (toast) => { send('sessions', store.list()); send('toast', toast); },
  resolvePid: (id, hookParentPid) => helperSend({ cmd: 'resolve', id, pid: hookParentPid }),
});

function pushAll() {
  send('settings', settings);
  send('sessions', store.list());
  send('media', media);
  if (art.key) send('art', art);
}

// ------------------------------------------------------------------ tray

function trayIcon() {
  const img = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon.png'));
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Dynamic Island', enabled: false },
    { type: 'separator' },
    { label: hiddenByUser ? 'Show island' : 'Hide island', click: () => { hiddenByUser = !hiddenByUser; updateVisibility(); refreshTray(); } },
    { label: 'Move back to top centre', enabled: !!settings.position, click: () => goHome() },
    { label: 'Test: show a "done" alert', click: () => store.demo() },
    { type: 'separator' },
    { label: 'Sounds', type: 'checkbox', checked: settings.sounds, click: (i) => { settings.sounds = i.checked; saveSettings(); send('settings', settings); } },
    { label: 'Hide over full-screen apps', type: 'checkbox', checked: settings.hideInFullscreen, click: (i) => { settings.hideInFullscreen = i.checked; saveSettings(); updateVisibility(); } },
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
  if (s && s.pid) helperSend({ cmd: 'focus', pid: s.pid });
});
ipcMain.on('dismiss-session', (_e, id) => store.dismiss(id));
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
  createWindow();
  createTray();
  if (!process.argv.some((a) => a.startsWith('--capture='))) startHelper();
  startServer(store).catch((e) => console.error('[server]', e.message));
  setInterval(() => store.sweep(), 10000);
});
