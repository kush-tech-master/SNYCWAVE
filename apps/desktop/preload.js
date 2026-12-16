'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('syncwave', {
  getState: () => ipcRenderer.invoke('get-state'),
  openHost: () => ipcRenderer.invoke('open-host'),
  copy: (t) => ipcRenderer.invoke('copy', t),
  onState: (cb) => ipcRenderer.on('state', () => cb()),
});
