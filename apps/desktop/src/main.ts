// The app's main process. It keeps the engine running and is the only one that talks to it: the window asks through
// a narrow bridge (window/preload.cjs) and is told what the engine says. The page itself gets no Node and no files.
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { COMMANDS, EngineError, type Commands } from '../../../packages/protocol/src/index.ts';
import { EngineSupervisor, type EngineState } from './engine-supervisor.ts';
import { findEngine } from './find-engine.ts';

// A key in the environment would take priority over the user's own Claude login and cost them money (SPEC section 9).
// Gone before anything else runs, so nothing started from here inherits them.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;

// The window's page, as "npm run build" in this folder leaves it
const page = join(import.meta.dirname, '..', 'dist', 'window', 'index.html');
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | null = null;

const send = (channel: string, value: unknown): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
};

const noEngine: EngineState = {
  phase: 'failed', pid: null, device: null, deviceProblem: null, restarts: 0, lastOutageMs: null, projectFolder: null, fell: [],
  message: 'The engine program was not found. Build it first.',
};

const program = findEngine();
const supervisor = program
  ? new EngineSupervisor({
      program,
      device: process.env.GK_ENGINE_DEVICE === 'clock' ? 'clock' : 'system',
      settings: join(app.getPath('userData'), 'engine'),
      onState: (state) => send('gk:engine', state),
      onMeter: (meter) => send('gk:meter', meter),
      onEvent: (event) => send('gk:event', event),
    })
  : null;

// Only this app's own page may ask for anything
function fromOurPage(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame !== null && event.senderFrame === window?.webContents.mainFrame && event.senderFrame.url === pageUrl;
}

/** What the page is told when a command did not go through: the engine's own words, and what it sent to help. */
interface Refusal {
  message: string;
  reason: string | null;
  data: Record<string, unknown>;
}

function refusalOf(error: unknown): Refusal {
  if (error instanceof EngineError) return { message: error.message, reason: error.reason ?? null, data: error.data };
  return { message: error instanceof Error ? error.message : String(error), reason: null, data: {} };
}

// Commands that name a place on the disk. The page does not choose places: where a project, an audio file or an
// export is comes from a dialog of the system, asked for by this process.
const namesAPlace = new Set<string>(['project.create', 'project.open', 'asset.import']);
// A scan for plugins searches the system's usual folders. Other folders are a place on the disk too.
const placeIn: Record<string, string> = { 'render.export': 'path', 'plugin.scan': 'folders' };

async function commandFromPage(name: unknown, params: unknown): Promise<unknown> {
  if (typeof name !== 'string' || !Object.hasOwn(COMMANDS, name)) throw new Error('That is not a command.');
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new Error('A command takes its values by name.');
  if (namesAPlace.has(name) || (Object.hasOwn(placeIn, name) && placeIn[name]! in params)) throw new Error('The window does not choose places on the disk.');
  if (!supervisor) throw new Error(noEngine.message!);

  // What comes from the window is the user's own hand, whatever the page says it is
  const command = name as keyof Commands;
  return supervisor.command(command, { ...params, meta: { source: 'user' } } as Commands[typeof command]['params']);
}

ipcMain.handle('gk:engine-state', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return supervisor?.state ?? noEngine;
});

ipcMain.handle('gk:command', async (event, name: unknown, params: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  try {
    return { ok: true, value: await commandFromPage(name, params) };
  } catch (error) {
    return { ok: false, refusal: refusalOf(error) };
  }
});

// For the app's own tests, and only when whoever starts the app asks for it: a way to send a command as someone
// other than the user, as the AI will once it is in the app. It is a function in this process. The page cannot
// reach it; a test reaches it through Playwright, which started the app. Places on the disk are not taken here
// either.
if (process.env.GK_TEST_DOOR === '1') {
  (globalThis as { gkDoor?: unknown }).gkDoor = async (name: unknown, params: unknown): Promise<unknown> => {
    try {
      if (typeof name !== 'string' || !Object.hasOwn(COMMANDS, name)) throw new Error('That is not a command.');
      if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new Error('A command takes its values by name.');
      if (namesAPlace.has(name) || (Object.hasOwn(placeIn, name) && placeIn[name]! in params)) throw new Error('The door does not choose places on the disk.');
      if (!supervisor) throw new Error(noEngine.message!);
      const command = name as keyof Commands;
      return { ok: true, value: await supervisor.command(command, params as Commands[typeof command]['params']) };
    } catch (error) {
      return { ok: false, refusal: refusalOf(error) };
    }
  };
}

async function startEngine(): Promise<void> {
  if (!supervisor) return;
  try {
    await supervisor.start();
    // Until the window can open a project itself, one is named when the app is started
    const folder = process.env.GK_OPEN_PROJECT;
    if (folder) await supervisor.command('project.open', { meta: { source: 'user' }, folder });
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
  void (supervisor?.shutdown() ?? Promise.resolve()).catch(() => {}).finally(() => app.quit());
});

// Not "await app.whenReady()" out here: Electron holds the ready event back until this module has finished
// loading, so waiting for it at the top level waits for ever (measured with Electron 45.8.2).
void app.whenReady().then(async () => {
  window = new BrowserWindow({
    // The page itself gets the smallest size the design is drawn for, whatever the system puts around it
    useContentSize: true,
    width: 1280,
    height: 800,
    minWidth: 1280,
    minHeight: 800,
    title: 'Groovekeeper',
    backgroundColor: '#0E0F11', // the ground colour of the design, so the window is not white before the page is there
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
