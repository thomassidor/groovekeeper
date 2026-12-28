// The app's main process. M2: a bare, unstyled, throwaway test window (SPEC section 18 allows exactly this before
// the interface proper). It starts the engine, shows its state, and has Play and Stop.
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EngineSupervisor } from './engine-supervisor.ts';
import { findEngine } from './find-engine.ts';
import { writeTone } from './tone.ts';

// A key in the environment would take priority over the user's own Claude login and cost them money (SPEC section 9).
// Gone before anything else runs, so nothing started from here inherits them.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;

const page = join(import.meta.dirname, 'window', 'index.html');
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | null = null;
let scratch: string | null = null;

const send = (channel: string, value: unknown): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
};

const program = findEngine();
const supervisor = program
  ? new EngineSupervisor({
      program,
      device: process.env.GK_ENGINE_DEVICE === 'clock' ? 'clock' : 'system',
      onState: (state) => send('engine:state', state),
      onMeter: (meter) => send('engine:meter', meter),
    })
  : null;

// Only this app's own page may ask for anything
function fromOurPage(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url === pageUrl;
}

function handle(channel: string, action: () => Promise<unknown>): void {
  ipcMain.handle(channel, async (event) => {
    if (!fromOurPage(event)) throw new Error('Not allowed.');
    try {
      return { ok: true, value: await action() };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

handle('engine:get-state', async () => supervisor?.state ?? { phase: 'failed', message: 'The engine program was not found. Build it first.' });
handle('engine:play', async () => supervisor?.play(0));
handle('engine:stop', async () => supervisor?.stop());
handle('engine:position', async () => supervisor?.position());

async function startEngine(): Promise<void> {
  if (!supervisor) return;
  let file = process.env.GK_PROBE_FILE;
  if (!file) {
    scratch = mkdtempSync(join(tmpdir(), 'groovekeeper-probe-'));
    file = join(scratch, 'tone.wav');
    writeTone(file);
  }
  try {
    await supervisor.start();
    await supervisor.load(file);
  } catch {
    // the state already says what went wrong, and the window shows it
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
});

app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  void (supervisor?.shutdown() ?? Promise.resolve())
    .catch(() => {})
    .finally(() => {
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      app.quit();
    });
});

// Not "await app.whenReady()" out here: Electron holds the ready event back until this module has finished
// loading, so waiting for it at the top level waits for ever (measured with Electron 45.8.2).
void app.whenReady().then(async () => {
  window = new BrowserWindow({
    width: 520,
    height: 360,
    title: 'Groovekeeper engine test',
    webPreferences: {
      preload: join(import.meta.dirname, 'window', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.setMenu(null);
  await window.loadFile(page);
  void startEngine();
});
