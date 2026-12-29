// The only bridge between the page and the main process. The page gets these few functions and nothing of Node.
// A sandboxed preload script has to be CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (listener) => {
  ipcRenderer.on(channel, (_event, value) => listener(value));
};

contextBridge.exposeInMainWorld('gk', {
  // Resolves with { ok: true, value } or { ok: false, refusal: { message, reason, data } }
  command: (name, params) => ipcRenderer.invoke('gk:command', name, params ?? {}),
  engineState: () => ipcRenderer.invoke('gk:engine-state'),
  onEngineState: listen('gk:engine'),
  onEvent: listen('gk:event'),
  onMeter: listen('gk:meter'),
});
