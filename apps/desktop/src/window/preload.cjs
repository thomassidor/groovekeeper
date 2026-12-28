// The only bridge between the page and the main process. The page gets these few functions and nothing of Node.
// A sandboxed preload script has to be CommonJS.
const { contextBridge, ipcRenderer } = require('electron');

const ask = async (channel) => {
  const answer = await ipcRenderer.invoke(channel);
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
};

contextBridge.exposeInMainWorld('engine', {
  getState: () => ask('engine:get-state'),
  play: () => ask('engine:play'),
  stop: () => ask('engine:stop'),
  position: () => ask('engine:position'),
  onState: (listener) => ipcRenderer.on('engine:state', (_event, state) => listener(state)),
  onMeter: (listener) => ipcRenderer.on('engine:meter', (_event, meter) => listener(meter)),
});
