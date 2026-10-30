const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = ['sessions', 'media', 'art', 'toast', 'settings', 'ctrl', 'drag-cancel', 'permissions',
  'usage', 'launcher', 'shelf', 'recap', 'lyrics', 'levels', 'speak-test', 'pointer-release'];

contextBridge.exposeInMainWorld('island', {
  on: (channel, fn) => {
    if (!CHANNELS.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  setInteractive: (on) => ipcRenderer.send('interactive', !!on),
  media: (cmd) => ipcRenderer.send('media', cmd),
  focusSession: (id) => ipcRenderer.send('focus-session', id),
  dismissSession: (id) => ipcRenderer.send('dismiss-session', id),
  permission: (id, choice) => ipcRenderer.send('permission', { id, choice }),
  launch: (account, cwd) => ipcRenderer.send('launch', { account, cwd }),
  openFolder: (dir) => ipcRenderer.send('open-folder', dir),
  shelf: (op, arg = {}) => ipcRenderer.send('shelf', { op, ...arg }),
  // Dropped File objects -> real paths (Electron removed File.path).
  pathsForFiles: (files) => [...files].map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } }).filter(Boolean),
  panelOpened: () => ipcRenderer.send('panel-opened'),
  setSetting: (key, value) => ipcRenderer.send('set-setting', { key, value }),
  voices: (list) => ipcRenderer.send('voices', list),
  islandRect: (rect) => ipcRenderer.send('island-rect', rect),
  dragStart: () => ipcRenderer.send('drag-start'),
  dragMove: (dx, dy, w, h) => ipcRenderer.send('drag-move', { dx, dy, w, h }),
  dragEnd: () => ipcRenderer.send('drag-end'),
});
