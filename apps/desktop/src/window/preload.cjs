// The only bridge between the page and the main process. The page gets these few functions and nothing of Node.
// A sandboxed preload script has to be CommonJS.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel) => (listener) => {
  ipcRenderer.on(channel, (_event, value) => listener(value));
};

contextBridge.exposeInMainWorld('gk', {
  // Resolves with { ok: true, value } or { ok: false, refusal: { message, reason, data } }
  command: (name, params) => ipcRenderer.invoke('gk:command', name, params ?? {}),
  engineState: () => ipcRenderer.invoke('gk:engine-state'),
  restartEngine: () => ipcRenderer.invoke('gk:engine-restart'),
  onEngineState: listen('gk:engine'),
  onEvent: listen('gk:event'),
  onMeter: listen('gk:meter'),
  onLevels: listen('gk:levels'),
  // The pages that are not the main window: which one is shown and what it holds, and what the user pressed there
  flow: () => ipcRenderer.invoke('gk:flow-state'),
  act: (action) => ipcRenderer.invoke('gk:flow-act', action),
  onFlow: listen('gk:flow'),
  // The AI's work on the open project: where it stands, and what the user pressed or wrote
  agent: () => ipcRenderer.invoke('gk:agent-state'),
  agentAct: (action) => ipcRenderer.invoke('gk:agent-act', action),
  onAgent: listen('gk:agent'),
  // The sounds of the user's sample folder, for the list in Settings
  sounds: () => ipcRenderer.invoke('gk:sounds'),
  // How wide the window itself is, in pixels
  windowWidth: () => ipcRenderer.invoke('gk:window-width'),
  // The menu (open, export, settings and so on), opened at a place in the window
  menu: (at) => ipcRenderer.invoke('gk:menu', { x: Number(at?.x), y: Number(at?.y) }),
  // Files the user dropped on the window. Where they are is read here and sent on: the page is not told.
  dropped: (files) => ipcRenderer.invoke('gk:dropped', Array.from(files, (file) => webUtils.getPathForFile(file))),
});
