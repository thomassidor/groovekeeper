// The smallest program that shows a page of the gallery in the same browser the app has: for the screenshots
// and the tests of packages/design. The page gets no Node and no way out. The page's file is the last word.
const { resolve } = require('node:path');
const { app, BrowserWindow } = require('electron');

// The same picture on every screen: one page pixel is one picture pixel, and letters are smoothed in grey
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-lcd-text');

// Started by a test where somebody is working at the computer (GK_WINDOWS_AWAY=1): the window is drawn, but beyond
// the edge of the screen, never in front and without a button in the taskbar
const away = process.env.GK_WINDOWS_AWAY === '1';
if (away) {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
});
app.on('window-all-closed', () => app.quit());

void app.whenReady().then(async () => {
  const window = new BrowserWindow({
    useContentSize: true,
    width: 1280,
    height: 800,
    title: 'Groovekeeper components',
    backgroundColor: '#0E0F11',
    ...(away ? { show: false, skipTaskbar: true, x: -16000, y: -16000 } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, ...(away ? { backgroundThrottling: false } : {}) },
  });
  if (away) window.showInactive();
  window.setMenu(null);
  await window.loadFile(resolve(process.argv[process.argv.length - 1]));
});
