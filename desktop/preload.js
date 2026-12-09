const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desk', {
  configure: c => ipcRenderer.invoke('configure', c),
  capture: match => ipcRenderer.invoke('capture', match),
  discord: (url, dataURL, text) => ipcRenderer.invoke('discord', url, dataURL, text),
  notify: (title, body) => ipcRenderer.invoke('notify', title, body),
  onHotkeyCapture: fn => ipcRenderer.on('hotkey-capture', (_e, d) => fn(d)),
  updateState: () => ipcRenderer.invoke('update-state'),
  updateCheck: () => ipcRenderer.invoke('update-check'),
  updateInstall: () => ipcRenderer.invoke('update-install'),
  onUpdateState: fn => ipcRenderer.on('update-state', (_e, s) => fn(s)),
  onBridgeShot: fn => ipcRenderer.on('bridge-shot', (_e, s) => fn(s)),
  riskGuard: (op, payload) => ipcRenderer.invoke('rg', op, payload),
  onTradeEvent: fn => ipcRenderer.on('trade-event', (_e, ev) => fn(ev))
});
