const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktopControl', {
  stop: () => ipcRenderer.send('desktop-control:stop'),
  handoff: input => ipcRenderer.send('desktop-control:handoff', input),
  onHandoffError: callback => { ipcRenderer.on('desktop-control:handoff-error', (_event, text) => callback(text)); },
  onState: callback => { ipcRenderer.on('desktop-control:state', (_event, state) => callback(state)); },
});
