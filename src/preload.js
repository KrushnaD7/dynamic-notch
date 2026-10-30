const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('island', {
  on: (channel, fn) => {
    if (!['sessions', 'media', 'art', 'toast', 'settings', 'ctrl', 'drag-cancel'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
  setInteractive: (on) => ipcRenderer.send('interactive', !!on),
  media: (cmd) => ipcRenderer.send('media', cmd),
  focusSession: (id) => ipcRenderer.send('focus-session', id),
  dismissSession: (id) => ipcRenderer.send('dismiss-session', id),
  dragStart: () => ipcRenderer.send('drag-start'),
  dragMove: (dx, dy, w, h) => ipcRenderer.send('drag-move', { dx, dy, w, h }),
  dragEnd: () => ipcRenderer.send('drag-end'),
});
