// The app's main process. It keeps the engine running and is the only one that talks to it: the window asks through
// a narrow bridge (window/preload.cjs) and is told what the engine says. The page itself gets no Node and no files.
import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, screen, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FakeScript } from 'keeperkit/llm';
import type { Stage } from '../../../packages/agent/src/index.ts';
import tokens from '../../../packages/design/tokens.json' with { type: 'json' };
import { COMMANDS, EngineError, type Commands } from '../../../packages/protocol/src/index.ts';
import { AgentHost } from './agent-host.ts';
import type { AgentView } from './agent-view.ts';
import { EngineSupervisor, type EngineState } from './engine-supervisor.ts';
import { findEngine, noEngineMessage, pageFile, preloadFile } from './where.ts';
import { Flow } from './flow.ts';
import { keepsSecrets, notTaken } from './guards.ts';
import { folderFromArgs } from './project-file.ts';
import { PluginLearner } from './plugin-learner.ts';
import type { FlowView } from './flow-view.ts';

// A key in the environment would take priority over the user's own Claude login and cost them money (SPEC section 9).
// Gone before anything else runs, so nothing started from here inherits them.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;

const page = pageFile;
const pageUrl = pathToFileURL(page).href;
let window: BrowserWindow | null = null;

const send = (channel: string, value: unknown): void => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
};

const noEngine: EngineState = {
  phase: 'failed', pid: null, device: null, deviceProblem: null, restarts: 0, lastOutageMs: null, projectFolder: null, fell: [],
  message: noEngineMessage,
};

// Started where somebody is working at the computer, by a test that says so with GK_WINDOWS_AWAY=1: the window is
// there as the test needs it (drawn, sized, pressed through the debugger), but beyond the edge of the screen, never
// in front, never with the keys, and without a button in the taskbar. The engine puts a plugin's window away the
// same way. Nobody who uses the app sets this.
const away = process.env.GK_WINDOWS_AWAY === '1';
const awayAt = { x: -16000, y: -16000 };
if (away) {
  // A window nobody can see is drawn all the same: Chromium would else stop drawing one that no screen shows
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}

// One running copy of the app. Two would share the app's own folder (the list of projects, the API key, what the
// engine knows of the plugins) and could open one project with two engines, which both write to it. A second start
// ends at once, before it has started anything, and the copy that runs comes to the front.
const first = app.requestSingleInstanceLock();
// A project the app was started on: by a double-click on the project's file, or with its folder as a word
const askedFor = folderFromArgs(process.argv.slice(1));
const openAsked = (folder: string): void => void flow?.openAsked(folder, agent?.view.running !== null && agent?.view.running !== undefined).catch(() => {});
// (A Mac hands a double-clicked file over this way, before or after the app is ready)
let askedEarly: string | null = null;
app.on('open-file', (event, path) => {
  event.preventDefault();
  const folder = folderFromArgs([path]);
  if (!folder) return;
  if (app.isReady() && flow) openAsked(folder);
  else askedEarly = folder;
});
app.on('second-instance', (_event, argv, cwd) => {
  // A second start on a project's file: the copy that runs opens that project
  const folder = folderFromArgs(argv.slice(1), cwd);
  if (folder) openAsked(folder);
  if (!window || window.isDestroyed()) return;
  // (Put away for a test, it comes back to where it was, and not in front of what the person is working in)
  if (away) return window.showInactive();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

const program = first ? findEngine() : null;
const supervisor = program
  ? new EngineSupervisor({
      program,
      device: process.env.GK_ENGINE_DEVICE === 'clock' ? 'clock' : 'system',
      settings: join(app.getPath('userData'), 'engine'),
      onState: (state) => {
        send('gk:engine', state);
        agent?.project(state.projectFolder);
      },
      onMeter: (meter) => send('gk:meter', meter),
      onLevels: (levels) => send('gk:levels', levels),
      onEvent: (event) => send('gk:event', event),
    })
  : null;

// The way into a project and out of it: opening, importing, the import report, export. Every place on the disk in
// it comes from the system's own dialog, shown by this process. New projects are made in a folder of the app's in
// the person's documents, unless whoever starts the app names another.
const flow = supervisor
  ? new Flow({
      // Before the engine holds another project, the AI's work on the one that is open has come to its end: the
      // tail of an edit would otherwise reach the other project
      command: async (name, params) => {
        if (name === 'project.open' || name === 'project.create') await agent?.leave();
        return supervisor.command(name, params);
      },
      async pickFolder(title) {
        if (!window || window.isDestroyed()) return null;
        // "dialog." each time, and not a name taken from it once: a test puts its own answer there
        const picked = await dialog.showOpenDialog(window, { title, properties: ['openDirectory'] });
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
      userData: app.getPath('userData'),
      projects: process.env.GK_PROJECTS_DIR || join(app.getPath('documents'), 'Groovekeeper'),
      // The system's usual VST3 folders, unless the one who started the app named others (as its tests do)
      pluginFolders: process.env.GK_PLUGIN_FOLDERS ? process.env.GK_PLUGIN_FOLDERS.split(delimiter).filter((place) => place !== '') : null,
      listen: (action) => learner?.act(action) ?? Promise.resolve(),
      showFile: (path) => shell.showItemInFolder(path),
      letGo: async () => {
        await agent?.leave();
        return supervisor.withoutProject();
      },
      changed: (view) => send('gk:flow', view),
    })
  : null;

// The AI's work on the open project. It reaches the engine as an agent does: through the commands, as "agent".
const agent: AgentHost | null = supervisor
  ? new AgentHost({
      engine: { command: (name, params) => supervisor.command(name, params) },
      changed: (view) => send('gk:agent', view),
      userData: app.getPath('userData'),
      version: app.getVersion(),
      secrets: { available: () => keepsSecrets(safeStorage), encrypt: (text) => safeStorage.encryptString(text), decrypt: (data) => safeStorage.decryptString(data) },
      scripted: () => (globalThis as { gkAgentScript?: (stage: Stage, run: number) => FakeScript }).gkAgentScript ?? null,
      // The sample folder: chosen in the system's own dialog
      // ("dialog." each time, and not a name taken from it once: a test puts its own answer there)
      pickFolder: async () => {
        if (!window || window.isDestroyed()) return null;
        const picked = await dialog.showOpenDialog(window, { title: 'Your sample folder', properties: ['openDirectory'] });
        return picked.canceled ? null : (picked.filePaths[0] ?? null);
      },
    })
  : null;

// Learning the user's plugins by listening to them: in engines of its own, beside the one the app plays with
const learner: PluginLearner | null = supervisor && program
  ? new PluginLearner({
      program,
      settings: join(app.getPath('userData'), 'engine'),
      folder: join(app.getPath('userData'), 'learning'),
      keeper: { command: (name, params) => supervisor.command(name, params) },
      // The settings page shows it, as part of what the flow shows
      changed: (view) => void flow?.learning(view).catch(() => {}),
    })
  : null;

const noAgent: AgentView = {
  open: false, started: false, mode: 'staged', arrangement: 'keep', flair: 'none', arrangementOpen: false, moments: [], momentsOpen: false, tryingAt: null, target: { name: 'Streaming', lufs: -14, ceilingDb: -1 }, targets: [], limits: { edits: 40, turns: 80 }, stages: [], running: null, working: null,
  since: null, turn: 0, chat: [], actions: [], claude: { state: 'unknown', who: null, hint: null }, scripted: false, runsOn: { use: 'claude-code', model: 'fable', effort: 'high', hasKey: false, canKeep: false, held: null }, outside: { on: false, address: null, file: null, stage: null },
  sounds: { folder: null, scanning: null, scannedAt: null, counts: { riser: 0, downer: 0, impact: 0, sweep: 0, other: 0 }, unread: 0, more: false, version: 0 },
};

const noFlow: FlowView = { screen: { at: 'welcome' }, recent: [], problem: noEngine.message, roles: [], open: null };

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

// The page does not choose places on the disk: where a project, an audio file or an export is comes from a dialog
// of the system, asked for by this process. Which commands name a place, by themselves or inside a batch, is in
// guards.ts.
function heldBack(name: string, params: object, who: string): void {
  const why = notTaken(name, params);
  if (why === 'place') throw new Error(`The ${who} does not choose places on the disk.`);
  if (why) throw new Error('That is not a command.');
}

async function commandFromPage(name: unknown, params: unknown): Promise<unknown> {
  if (typeof name !== 'string' || !Object.hasOwn(COMMANDS, name)) throw new Error('That is not a command.');
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new Error('A command takes its values by name.');
  heldBack(name, params, 'window');
  if (!supervisor) throw new Error(noEngine.message!);

  // What comes from the window is the user's own hand, whatever the page says it is
  const command = name as keyof Commands;
  return supervisor.command(command, { ...params, meta: { source: 'user' } } as Commands[typeof command]['params']);
}

ipcMain.handle('gk:engine-state', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return supervisor?.state ?? noEngine;
});

// The engine was given up on (it kept stopping, or could not be started again), and the user asks for it once more.
// It opens the project that was open, as after any restart. With an engine there, or on its way, nothing is done.
ipcMain.handle('gk:engine-restart', async (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  if (supervisor?.state.phase !== 'failed') return;
  // The state says how it went, and the window shows it
  await supervisor.start().catch(() => {});
});

ipcMain.handle('gk:command', async (event, name: unknown, params: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  try {
    return { ok: true, value: await commandFromPage(name, params) };
  } catch (error) {
    return { ok: false, refusal: refusalOf(error) };
  }
});

ipcMain.handle('gk:flow-state', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return flow?.view ?? noFlow;
});

// What the user pressed on a page that is not the main window. An action names no place on the disk.
ipcMain.handle('gk:flow-act', async (event, action: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  await flow?.act(action);
});

ipcMain.handle('gk:agent-state', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return agent?.view ?? noAgent;
});

// The sounds of the user's sample folder, for the list in Settings: names and kinds, and where in the folder each is.
ipcMain.handle('gk:sounds', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return agent?.soundRows ?? [];
});

// What the user pressed or wrote in the agent panel. An action names no place on the disk and no command.
ipcMain.handle('gk:agent-act', async (event, action: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  await agent?.act(action);
});

// How wide the window is, less what the system puts around it. The page asks when it works out how much of its
// top bar the system's buttons take: its own idea of its width is not the window's where a test gives the page a
// size that the screen has no room for.
ipcMain.handle('gk:window-width', (event) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  return window && !window.isDestroyed() ? window.getContentSize()[0]! : 0;
});

// The menu, opened under the app's name in the top bar. The page says where that is in the window, and nothing else.
ipcMain.handle('gk:menu', (event, at: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  const { x, y } = (typeof at === 'object' && at !== null ? at : {}) as { x?: unknown; y?: unknown };
  if (!window || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const [width, height] = window.getContentSize();
  Menu.buildFromTemplate(menuItems()).popup({ window, x: Math.round(Math.max(0, Math.min(width!, x))), y: Math.round(Math.max(0, Math.min(height!, y))) });
});

// What the user dropped on the window. The paths are read from the dropped files by the preload script, which the
// page can't reach into: a file the page makes up itself has no path.
ipcMain.handle('gk:dropped', async (event, paths: unknown) => {
  if (!fromOurPage(event)) throw new Error('Not allowed.');
  await flow?.dropped(paths);
});

// For the app's own tests, and only when whoever starts the app asks for it: a way to send a command as someone
// other than the user, as the AI will once it is in the app. It is a function in this process. The page cannot
// reach it; a test reaches it through Playwright, which started the app. Places on the disk are not taken here
// either.
if (process.env.GK_TEST_DOOR === '1') {
  // What a test runs here comes in through the debugger, and the debugger does not wait for the code that is
  // running to end: it lands in the middle of it. Landed in the middle of a send to the engine, a second send
  // loses its bytes: the stream it writes to is cleared by the send it interrupted, and the command is never seen
  // by the engine and never answered. So a door does nothing where it lands. It first lets the code it landed in
  // run to its end, and then takes a turn of the loop of its own.
  const landed = async (): Promise<void> => {
    await null;
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  (globalThis as { gkLanded?: unknown }).gkLanded = landed;
  (globalThis as { gkDoor?: unknown }).gkDoor = async (name: unknown, params: unknown): Promise<unknown> => {
    await landed();
    try {
      if (typeof name !== 'string' || !Object.hasOwn(COMMANDS, name)) throw new Error('That is not a command.');
      if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new Error('A command takes its values by name.');
      heldBack(name, params, 'door');
      if (!supervisor) throw new Error(noEngine.message!);
      const command = name as keyof Commands;
      const entry = { name: command as string, at: Date.now(), ms: null as number | null };
      doorLog.push(entry);
      if (doorLog.length > 12) doorLog.shift();
      try {
        return { ok: true, value: await supervisor.command(command, params as Commands[typeof command]['params']) };
      } finally {
        entry.ms = Date.now() - entry.at;
      }
    } catch (error) {
      return { ok: false, refusal: refusalOf(error) };
    }
  };

  // For a test whose command was never answered: where it got stuck. What came through the door last and how long
  // each took, how long this process's own loop has stood still at worst, what the engine has not answered, whether
  // the engine answers now, and the last steps it has done.
  const doorLog: Array<{ name: string; at: number; ms: number | null }> = [];
  let worstStallMs = 0;
  let stallAt = 0;
  let ticked = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - ticked - 200 > worstStallMs) {
      worstStallMs = now - ticked - 200;
      stallAt = now;
    }
    ticked = now;
  }, 200).unref();
  const within = async <T>(ms: number, asked: Promise<T>): Promise<T | string> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve(`not answered within ${ms} ms`), ms);
    });
    return Promise.race([asked.catch((error: unknown) => `refused: ${error instanceof Error ? error.message : String(error)}`), late]).finally(() => clearTimeout(timer));
  };
  (globalThis as { gkDiagnose?: unknown }).gkDiagnose = async (): Promise<unknown> => {
    await landed();
    const now = Date.now();
    // First of all, before the questions below add to it: what the engine saw on its link
    const trace = supervisor ? await within(3000, supervisor.trace()) : 'no engine';
    const asked = Date.now();
    const ping = supervisor ? await within(3000, supervisor.command('transport.get', { meta: { source: 'user' } }).then(() => `answered in ${Date.now() - asked} ms`)) : 'no engine';
    const steps = supervisor
      ? await within(3000, supervisor.command('history.list', { meta: { source: 'user' }, limit: 4 }).then((list) => list.entries.map((entry) => `${entry.seq} ${entry.command}`)))
      : 'no engine';
    return {
      door: doorLog.map((one) => `${one.name}: ${one.ms === null ? `unanswered for ${now - one.at} ms` : `${one.ms} ms`}`),
      worstStallOfThisProcessMs: worstStallMs,
      thatStallWasMsAgo: stallAt ? now - stallAt : null,
      supervisor: supervisor?.diagnose() ?? null,
      engineNow: ping,
      lastSteps: steps,
      engineSaw: trace,
    };
  };
}

// Also for the tests only: a scripted model in place of Claude, given as data. For each stage, the answers of each of
// its runs, turn by turn. The app's tests have no login and must not use one.
if (process.env.GK_TEST_DOOR === '1') {
  (globalThis as { gkScriptAgent?: unknown }).gkScriptAgent = (scripts: Record<string, FakeScript[]>): void => {
    (globalThis as { gkAgentScript?: unknown }).gkAgentScript = (stage: Stage, run: number): FakeScript => scripts[stage]?.[run - 1] ?? [];
    agent?.renew();
  };
}

async function startEngine(): Promise<void> {
  if (!supervisor) return;
  try {
    await supervisor.start();
    // Whoever starts the app can name a project to open at once
    const folder = process.env.GK_OPEN_PROJECT || askedEarly || askedFor;
    if (folder) await flow?.openFolder(folder);
  } catch {
    // the state already says what went wrong, and the window shows it
    flow?.notOpening();
  }
}

// The drawn window has no place for these, so they are in a menu: back to the page where a project is opened or
// made, the import report of the open project, and the export. The menu is the system's own. It is there for its
// keys, and it opens under the app's name in the top bar (on a Mac it is also at the top of the screen).
function menuItems(): MenuItemConstructorOptions[] {
  return [
    { id: 'open', label: 'Open or import\u2026', accelerator: 'CmdOrCtrl+O', click: () => void flow?.act({ do: 'welcome' }) },
    { id: 'report', label: 'Import report', click: () => void flow?.act({ do: 'report' }) },
    { id: 'export', label: 'Export\u2026', accelerator: 'CmdOrCtrl+E', click: () => void flow?.act({ do: 'export' }) },
    { type: 'separator' },
    { id: 'settings', label: 'Settings', accelerator: 'CmdOrCtrl+,', click: () => void flow?.act({ do: 'settings' }) },
    { type: 'separator' },
    { role: 'quit' },
  ];
}

function menu(): MenuItemConstructorOptions[] {
  const file: MenuItemConstructorOptions = { label: 'File', submenu: menuItems() };
  // On a Mac the first menu is the app's own, and typing in a field needs the menu that holds copy and paste
  return process.platform === 'darwin' ? [{ role: 'appMenu' }, file, { role: 'editMenu' }] : [file];
}

// The window has no title bar of the system's. Its own top bar is what it is moved by, and the system's buttons
// (minimise, maximise, close) stand in that bar's corner: as high as the bar less the line under it, in the bar's
// colours. The bar is higher in the wide layout (packages/design/tokens.json, layout).
const [wideWidth, wideHeight] = tokens.layout.wide.window.value as [number, number];
function systemButtons(): { color: string; symbolColor: string; height: number } {
  const [width, height] = window && !window.isDestroyed() ? window.getContentSize() : [0, 0];
  const layout = width! >= wideWidth && height! >= wideHeight ? tokens.layout.wide : tokens.layout.compact;
  return { color: tokens.color.ground.panel.value, symbolColor: tokens.color.text.primary.value, height: layout.topBar.value - 1 };
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
});

app.on('window-all-closed', () => app.quit());

let quitting = false;
app.on('before-quit', (event) => {
  // A second copy has started nothing, and has nothing to stop
  if (quitting || !first) return;
  quitting = true;
  event.preventDefault();
  // The AI's work and a plugin that is being listened to are seen to their end, but not for ever: they wait for
  // the engine, and an engine that hangs (a plugin stuck in it) would keep the app running with no window. The
  // engine is stopped whatever came of them.
  const within = (work: Promise<unknown> | undefined, ms: number): Promise<unknown> =>
    Promise.race([Promise.resolve(work).catch(() => {}), new Promise((done) => setTimeout(done, ms))]);
  void within(agent?.shutdown(), 8000)
    .then(() => within(learner?.shutdown(), 5000))
    .then(() => supervisor?.shutdown())
    .catch(() => {})
    .finally(() => app.quit());
});

const begin = async (): Promise<void> => {
  // A screen 768 pixels high has no room for a page of 800 under the taskbar, the window's title and its menu:
  // the window starts as high as there is room for. It can be made as low as 720, which every page still holds
  // at (what is too long for it scrolls); it is not made narrower than the design is drawn for.
  const leastHeight = 720;
  const room = screen.getPrimaryDisplay().workAreaSize;
  const roomHigh = room.height - 60;
  window = new BrowserWindow({
    // The page itself gets the size the design is drawn for, whatever the system puts around it
    useContentSize: true,
    // Where the screen has the room, a little wider than the design is drawn for: the system's buttons stand in the
    // top bar's corner, and at 1280 the bar leaves its tempo and key out to make room for them
    width: Math.max(1280, Math.min(1280 + 144, room.width)),
    height: Math.max(leastHeight, Math.min(800, roomHigh)),
    minWidth: 1280,
    minHeight: leastHeight,
    title: 'Groovekeeper',
    // One bar at the top, the window's own (docs/decisions/0014): no title bar and no row of menus of the system's
    titleBarStyle: 'hidden',
    titleBarOverlay: systemButtons(),
    // On a Mac the three buttons stand on the left, at the middle of the bar's height
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: '#0E0F11', // the ground colour of the design, so the window is not white before the page is there
    ...(away ? { show: false, skipTaskbar: true, ...awayAt } : {}),
    webPreferences: {
      preload: preloadFile,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // (Put away, it is still drawn at the screen's pace: the tests measure that)
      ...(away ? { backgroundThrottling: false } : {}),
    },
  });
  if (away) window.showInactive();
  // The page needs nothing a browser asks leave for: no microphone, no camera, no clipboard read, no notices.
  // Left alone, Electron says yes to every such request. Here each one is refused, asked or only looked up.
  const session = window.webContents.session;
  session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu()));
  // (A Mac has no such buttons to give a height to: its own stand where they were put above)
  if (process.platform !== 'darwin') {
    const made = window;
    made.on('resize', () => made.setTitleBarOverlay(systemButtons()));
  }
  // Started on a project: the window's first page says so, and not that a song can be started
  const asked = process.env.GK_OPEN_PROJECT || askedEarly || askedFor;
  if (asked) flow?.opening(asked);
  await window.loadFile(page);
  void startEngine();
};

// Not "await app.whenReady()" out here: Electron holds the ready event back until this module has finished
// loading, so waiting for it at the top level waits for ever (measured with Electron 45.8.2).
if (first) void app.whenReady().then(begin);
else app.quit();
