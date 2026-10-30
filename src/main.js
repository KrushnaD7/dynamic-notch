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
  try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
}

// ------------------------------------------------------------------ window

let win = null;
let tray = null;
let hiddenByUser = false;
let fullscreenApp = false;

function placeWindow() {
  if (!win) return;
  const { bounds } = screen.getPrimaryDisplay();
  win.setBounds({ x: Math.round(bounds.x + (bounds.width - WIN_W) / 2), y: bounds.y, width: WIN_W, height: WIN_H });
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
        .runCapture({ win, store, send, dir: capture.slice('--capture='.length) })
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
