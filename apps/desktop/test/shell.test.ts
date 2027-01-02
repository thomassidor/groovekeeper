// The whole app: Electron starts, the window opens and shows the project the engine has, follows every change, and
// stays when the engine is killed. Driven through Playwright. The engine runs with "--device clock", so no sound card.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Commands, type Meta } from '../../../packages/protocol/src/index.ts';
import { pixelsApart, readPng } from '../../../packages/design/test/png.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import type { Answer, Bridge, FromPage } from '../src/window/bridge.ts';
import { engineProgram } from './find-engine.ts';

const appFolder = resolve(import.meta.dirname, '..');
// The electron package's main export is the path of the program it downloaded. Asked for only when the tests
// run: where they are skipped, the program need not be there.
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;

// Pictures of the window that are kept for each system, for the owner to approve: apps/desktop/screenshots.
// GK_UPDATE_SHOTS=1 writes them anew. Where none is kept, or the window no longer looks like it, the new picture
// is written to apps/desktop/out/shots to be looked at.
const keptShots = join(appFolder, 'screenshots', process.platform);
const newShots = join(appFolder, 'out', 'shots', process.platform);

const user: Meta = { source: 'user' };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!engineProgram)('the app with its engine', () => {
  let folder: string;
  let project: string;
  let app: ElectronApplication;
  let page: Page;
  let enginePid = 0;
  let bassId = '';
  const pageErrors: string[] = [];

  /** The text of the one element with this data-gk name. */
  const text = async (name: string): Promise<string> => (await page.locator(`[data-gk="${name}"]`).first().textContent()) ?? '';
  const trackNames = (): Promise<string[]> => page.locator('.w-tl-rows .c-tr-name').allTextContents();
  /** The header of the track with this name: its name, its kind and its switches. */
  const header = (name: string) => page.locator('.w-tl-rows .c-tr', { has: page.locator('.c-tr-name', { hasText: new RegExp(`^${name}$`) }) });
  /** A transport button of the top bar, and whether it is down. */
  const button = (name: 'Play' | 'Stop' | 'Loop') => page.getByRole('button', { name, exact: true });
  const down = async (name: 'Play' | 'Stop' | 'Loop'): Promise<boolean> => (await button(name).getAttribute('aria-pressed')) === 'true';
  /** How many steps of the top bar's meter are lit. */
  const lit = (): Promise<number> => page.locator('.w-loud .c-meter rect:not(.m-off):not(.m-mark)').count();
  /** A level as the top bar writes it, "−6.0 dB" or "−6.0 dBTP", as a number. */
  const decibels = (text: string): number => Number(text.replace('\u2212', '-').replace(/ dB(TP)?$/, ''));
  const engine = async (): Promise<{ phase: string; pid: number; restarts: number }> => {
    const element = page.locator('[data-gk="engine"]');
    return { phase: (await element.getAttribute('data-phase')) ?? '', pid: Number(await element.getAttribute('data-pid')), restarts: Number(await element.getAttribute('data-restarts')) };
  };

  async function until<T>(what: string, read: () => Promise<T>, wanted: (value: T) => boolean, timeout = 15000): Promise<T> {
    const end = Date.now() + timeout;
    let value = await read();
    while (!wanted(value)) {
      if (Date.now() > end) throw new Error(`Waited ${timeout} ms for ${what}. It is still ${JSON.stringify(value)}.`);
      await sleep(50);
      value = await read();
    }
    return value;
  }

  /** Holds a part of the window against its kept picture. Another computer smooths letters a little differently. */
  async function looksAsKept(name: string, selector: string): Promise<void> {
    await page.mouse.move(0, 0);
    const shot = await page.locator(selector).screenshot({ animations: 'disabled', caret: 'hide' });
    const file = join(keptShots, `${name}.png`);
    const write = (folder: string): void => {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${name}.png`), shot);
    };
    if (process.env.GK_UPDATE_SHOTS === '1') return write(keptShots);
    if (!existsSync(file)) return write(newShots);

    const now = readPng(shot);
    const { count, where } = pixelsApart(now, readPng(readFileSync(file)), 40);
    const same = count <= now.width * now.height * 0.002;
    if (!same) write(newShots);
    expect(same, `${name} no longer looks like its kept picture: ${count} of ${now.width * now.height} pixels differ, ${where}. The new one is in ${newShots}.`).toBe(true);
  }

  /** A command sent the way the window sends one: through the bridge, without saying who sends it. */
  function command<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>> {
    return page.evaluate(([n, p]) => (globalThis as unknown as { gk: Bridge }).gk.command(n as never, p as never), [name, params ?? {}] as const) as Promise<Answer<Commands[K]['result']>>;
  }

  async function done<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Commands[K]['result']> {
    const answer = await command(name, params);
    if (!answer.ok) throw new Error(`${name} was refused: ${answer.refusal.message}`);
    return answer.value;
  }

  beforeAll(async () => {
    // The window's page, built as the app loads it

    // A project made ahead, with an engine of the test's own: the window can't make or open one by itself yet
    folder = mkdtempSync(join(tmpdir(), 'gk-shell-'));
    project = join(folder, 'Night Drive');
    const tone = join(folder, 'tone.wav');
    writeTone(tone, 20);
    const own = await startEngine({ program: engineProgram!, device: 'clock' });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: project, name: 'Night Drive', bpm: 96 });
    const { asset } = await client.command('asset.import', { meta: user, path: tone });
    bassId = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Bass' })).track.id;
    await client.command('track.create', { meta: user, kind: 'bus', name: 'Drums' });
    await client.command('clip.add', { meta: user, trackId: bassId, assetId: asset.id, at: { beats: 0 } });
    client.close();
    await own.stop();

    app = await electron.launch({
      executablePath: electronProgram(),
      // One page pixel is one picture pixel, and letters are smoothed in grey: the same picture on every screen
      // What the app keeps of its own goes to a folder of the test's, not to the person's
      args: [appFolder, `--user-data-dir=${join(folder, 'user')}`, '--force-device-scale-factor=1', '--disable-lcd-text'],
      env: {
        ...(process.env as Record<string, string>),
        GK_ENGINE: engineProgram!,
        GK_ENGINE_DEVICE: 'clock',
        GK_OPEN_PROJECT: project,
        // made-up values: the app has to drop both before it starts anything
        ANTHROPIC_API_KEY: 'made-up-key-for-the-test',
        ANTHROPIC_AUTH_TOKEN: 'made-up-token-for-the-test',
      },
    });
    page = await app.firstWindow();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    // The page has the size of the design's small window whatever screen there is: a build machine's is smaller,
    // and a window can't be larger than its screen
    await page.setViewportSize({ width: 1280, height: 800 });
    await until('the engine to be ready', engine, (state) => state.phase === 'ready');
    await until('the project to show', () => text('project-name'), (name) => name === 'Night Drive');
  }, 120000);

  afterAll(async () => {
    await app?.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('the window is locked down: isolated, sandboxed, no Node in the page', async () => {
    const settings = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      // Electron has this and does not list it in its types
      const contents = window.webContents as unknown as { getLastWebPreferences(): Electron.WebPreferences | null };
      const preferences = contents.getLastWebPreferences()!;
      return {
        windows: BrowserWindow.getAllWindows().length,
        contextIsolation: preferences.contextIsolation,
        nodeIntegration: preferences.nodeIntegration,
        sandbox: preferences.sandbox,
        webSecurity: preferences.webSecurity,
      };
    });
    expect(settings).toEqual({ windows: 1, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true });

    const inPage = await page.evaluate(() => {
      const w = globalThis as unknown as Record<string, unknown>;
      return { require: typeof w.require, process: typeof w.process, gk: Object.keys(w.gk as object).sort() };
    });
    expect(inPage).toEqual({ require: 'undefined', process: 'undefined', gk: ['act', 'agent', 'agentAct', 'command', 'dropped', 'engineState', 'flow', 'menu', 'onAgent', 'onEngineState', 'onEvent', 'onFlow', 'onLevels', 'onMeter', 'restartEngine', 'sounds', 'windowWidth'] });
  });

  test('the page is refused what a browser asks leave for: it needs none of it', async () => {
    // Page code, written as text: this file is checked as Node code, which knows no navigator
    const asked = await page.evaluate(`(async () => {
      const states = {};
      for (const name of ['microphone', 'camera', 'geolocation', 'notifications', 'clipboard-read']) {
        states[name] = await navigator.permissions.query({ name }).then((status) => status.state, () => 'not known');
      }
      // What is on the clipboard is not looked at here: only whether the page would get it
      const clipboard = await navigator.clipboard.readText().then(() => 'read', (error) => error.name);
      return { states, clipboard };
    })()`);
    expect(asked).toEqual({
      states: { microphone: 'denied', camera: 'denied', geolocation: 'denied', notifications: 'denied', 'clipboard-read': 'denied' },
      clipboard: 'NotAllowedError',
    });
  });

  test('API keys in the environment are gone before anything starts', async () => {
    const keys = await app.evaluate(() => [process.env.ANTHROPIC_API_KEY ?? null, process.env.ANTHROPIC_AUTH_TOKEN ?? null]);
    expect(keys).toEqual([null, null]);
  });

  test('the window shows the project the engine has, in the design\'s own type', async () => {
    expect(await page.title()).toBe('Groovekeeper');
    expect(await text('tempo')).toBe('96 bpm');
    expect(await text('key')).toBe('key not set');
    expect(await trackNames()).toEqual(['Bass', 'Drums', 'Master']);
    expect(await page.locator('.w-tl-rows .c-tr-kind').allTextContents()).toEqual(['bus', 'master']);
    expect(await page.locator('[data-gk="timeline"]').getAttribute('aria-label')).toBe('The timeline of Night Drive: 3 tracks, 0 sections. Click to move playback, drag to move the picture. With the keys: left and right move it a bar, up and down pick a track, plus and minus zoom, 0 shows the whole song, C writes a note for the AI where playback stands.');
    // The one clip's waveform has come from the engine
    await until('the outline of the clip\'s audio', () => page.locator('[data-gk="timeline"]').getAttribute('data-outlines'), (count) => count === '1');
    expect(await text('bar')).toBe('1.1');
    expect(await text('time')).toBe('0:00.0');
    expect(await text('length')).toBe('of 0:20');
    expect(await down('Play')).toBe(false);
    expect(await down('Loop')).toBe(false);
    // Nothing has played, so nothing is measured; and loudness is not measured before milestone 5
    expect(await text('loudness')).toBe('\u2013 LUFS');
    expect(await text('peak')).toBe('\u2013 dBTP');
    expect(await lit()).toBe(0);
    // The four stages stand still until the AI runs
    expect(await page.locator('.w-top .c-stage-name').allTextContents()).toEqual(['1 Prepare', '2 Arrange', '3 Mix', '4 Master']);
    expect(await page.locator('.w-top .c-stage-note').allTextContents()).toEqual(['to come', 'to come', 'to come', 'to come']);
    await page.evaluate('document.fonts.ready.then(() => undefined)');
    await looksAsKept('top-bar', '.w-top');
    // The times of day in the list are written as one that never changes, so that the picture is the same at any hour
    await page.locator('.c-act-time').evaluateAll((all) => {
      for (const one of all) one.textContent = '14:31';
    });
    await looksAsKept('window', '[data-gk="frame"]');

    // The fonts are the design system's, loaded from the app's own files, and the four panels have their sizes
    // Page code, written as text: this file is checked as Node code, which knows no document
    const look = (await page.evaluate(`(async () => {
      await document.fonts.ready;
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return { width: Math.round(r.width), height: Math.round(r.height) };
      };
      return {
        grotesk: document.fonts.check('13px "Space Grotesk"'),
        mono: document.fonts.check('13px "Space Mono"'),
        family: getComputedStyle(document.body).fontFamily,
        background: getComputedStyle(document.body).backgroundColor,
        topBar: box('.w-top').height,
        agentPanel: box('.w-agent').width,
        trackName: box('.w-tl-head').width,
        detailPanel: box('.w-detail').height,
        row: box('.w-tl-rows .c-tr').height,
        ruler: box('.w-tl-corner').height,
        // The picture fills the lanes: what is left of the window beside the names and the agent panel
        lanes: box('[data-gk="timeline"]'),
      };
    })()`)) as { family: string };
    expect(look).toMatchObject({ grotesk: true, mono: true, background: 'rgb(14, 15, 17)', topBar: 52, agentPanel: 344, trackName: 304, detailPanel: 236, row: 33, ruler: 68, lanes: { width: 632, height: 512 } });
    expect(look.family).toContain('Space Grotesk');
    expect(pageErrors).toEqual([]);
  });

  test('one bar at the top: the window has no title bar of the system\'s, its own bar moves it, and the system\'s buttons have a corner of it', async () => {
    // Nothing of the system's is around the page: the window is as large as what it shows, and has no row of menus
    const frame = await app.evaluate(({ BrowserWindow }) => {
      const made = BrowserWindow.getAllWindows()[0]!;
      return { whole: made.getSize(), page: made.getContentSize(), menus: made.isMenuBarVisible() };
    });
    expect(frame.whole).toEqual(frame.page);
    // (A Mac has its menus in the system's bar at the top of the screen, whatever the window is like)
    if (process.platform !== 'darwin') expect(frame.menus).toBe(false);

    // The bar is what the window is moved by. What is pressed or pointed at in it is not.
    const region = (selector: string): Promise<string> => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).getPropertyValue('app-region')`) as Promise<string>;
    expect(await region('.w-top')).toBe('drag');
    // (The place kept for the project's name is wider than a short name: beside the name it moves the window too)
    expect(await region('.w-top .w-brand')).toBe('drag');
    for (const part of ['.w-top .w-brand-menu', '.w-top .w-transport .c-btn', '.w-top .c-stages', '.w-top > .c-btn', '.w-top [data-gk="peak"]']) expect(await region(part), part).toBe('no-drag');

    // The system's buttons (minimise, maximise, close) stand in a corner of the bar, and the bar keeps clear of
    // them: on the right, or on a Mac the left
    const [left, right] = (await page.evaluate(`(() => {
      const root = getComputedStyle(document.documentElement);
      return [parseFloat(root.getPropertyValue('--gk-system-left')), parseFloat(root.getPropertyValue('--gk-system-right'))];
    })()`)) as [number, number];
    expect(left + right).toBeGreaterThan(40);
    const bar = (await page.locator('.w-top').boundingBox())!;
    const first = (await page.locator('.w-top > :first-child').boundingBox())!;
    const last = (await page.locator('.w-top > :last-child').boundingBox())!;
    expect(first.x).toBeGreaterThanOrEqual(bar.x + left);
    expect(last.x + last.width).toBeLessThanOrEqual(bar.x + bar.width - right);

    // At the design's small size there is no room for all of the bar beside them: the tempo and key are left out,
    // and nothing is pressed together or pushed out of the window. In a wider window they are there.
    const tight = (): Promise<boolean> => page.locator('.w-top').evaluate((element) => element.classList.contains('is-tight'));
    const sized = async (width: number): Promise<void> => {
      await app.evaluate(({ BrowserWindow }, wide) => BrowserWindow.getAllWindows()[0]!.setContentSize(wide, 800), width);
      await page.setViewportSize({ width, height: 800 });
    };
    expect(await tight()).toBe(true);
    expect(await page.locator('[data-gk="tempo"]').isVisible()).toBe(false);
    expect(await page.locator('[data-gk="time"]').isVisible()).toBe(true);
    await sized(1500);
    await until('the whole bar', tight, (is) => !is);
    expect(await page.locator('[data-gk="tempo"]').isVisible()).toBe(true);
    expect(await page.locator('.w-top').evaluate((element) => element.classList.contains('is-tighter'))).toBe(false);
    await sized(1280);
    await until('the narrow bar again', tight, (is) => is);

    // The menu that stood in the system's row opens under the app's name: the same things, with the same keys
    await app.evaluate(({ Menu }) => {
      const kept = globalThis as unknown as { gkPopped?: { items: string[]; at: [number, number] } };
      Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions): void {
        // (A thing of the system's own, as "quit" is, has the key that system gives it: Ctrl+Q on Linux, none on Windows)
        kept.gkPopped = { items: this.items.map((item) => (item.type === 'separator' ? '-' : item.role ? String(item.role) : `${item.id} ${item.accelerator ?? ''}`.trim())), at: [options?.x ?? -1, options?.y ?? -1] };
      };
    });
    const name = page.locator('.w-top .w-brand-menu');
    // The button is the mark, the name and the sign, and no wider: the empty stretch up to the transport opens nothing
    const place = (await page.locator('.w-top > .w-brand').boundingBox())!;
    const pressed = (await name.boundingBox())!;
    expect(pressed.width).toBeLessThan(place.width - 20);
    await page.mouse.click(place.x + place.width - 8, place.y + place.height / 2);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await app.evaluate(() => (globalThis as unknown as { gkPopped?: unknown }).gkPopped ?? null)).toBeNull();
    expect(await name.getAttribute('aria-haspopup')).toBe('menu');
    expect(await name.getAttribute('title')).toBe('Night Drive. Menu: open or import, export, settings');
    await name.click();
    const popped = (await until('the menu', () => app.evaluate(() => (globalThis as unknown as { gkPopped?: { items: string[]; at: [number, number] } }).gkPopped ?? null), (menu) => menu !== null))!;
    expect(popped.items).toEqual(['open CmdOrCtrl+O', 'report', 'export CmdOrCtrl+E', '-', 'settings CmdOrCtrl+,', '-', 'quit']);
    const button = (await name.boundingBox())!;
    expect(popped.at).toEqual([Math.round(button.x), Math.round(button.y + button.height)]);
    expect(pageErrors).toEqual([]);
  });

  test('started by a test, the window is out of the way of whoever works at the computer, and drawn all the same', async () => {
    // (GK_WINDOWS_AWAY=0 shows the windows, to watch a test: then there is nothing to hold here)
    if (process.env.GK_WINDOWS_AWAY !== '1') return;
    const at = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      return { ...window.getBounds(), visible: window.isVisible(), focused: window.isFocused(), minimised: window.isMinimized() };
    });
    // Beyond the edge of any screen, shown (so that it is drawn as it is for a person), and not the window with the keys
    // (A Mac keeps a window on a screen whatever place it is given: there only the rest holds)
    if (process.platform !== 'darwin') {
      expect(at.x + at.width).toBeLessThan(-5000);
      expect(at.y + at.height).toBeLessThan(-5000);
    }
    expect(at).toMatchObject({ visible: true, focused: false, minimised: false });
    // To the page it is in sight and in focus, so it draws and takes keys as it does for a person
    expect(await page.evaluate('document.visibilityState + " " + document.hasFocus()')).toBe('visible true');
    // It is drawn at the screen's pace: a second of frames is far more than the handful a window that is put away gets
    const frames = (await page.evaluate(`new Promise((resolve) => { let n = 0; const began = performance.now(); const next = () => { n++; performance.now() - began < 1000 ? requestAnimationFrame(next) : resolve(n); }; requestAnimationFrame(next); })`)) as number;
    expect(frames).toBeGreaterThan(30);
  });

  test('the pointer says what is under it: a hand on what is pressed, an arrow on what is only shown', async () => {
    const pointer = (selector: string): Promise<string> =>
      page.evaluate(`(() => { const one = document.querySelector(${JSON.stringify(selector)}); return one ? getComputedStyle(one).cursor + ' ' + getComputedStyle(one).userSelect : 'none there'; })()`) as Promise<string>;
    // What is pressed: a link in the AI's panel, the Note button and its words, a row's S and its switch, the menu
    // under the project's name, the button of the panel
    for (const pressed of ['.w-agent .c-link', '.w-tl-zoom .c-btn', '.w-tl-zoom .c-btn svg', '.w-tl-rows .c-tr .c-btn', '.w-tl-rows .c-tr .c-sw', '.w-brand-menu', '.ag-now .c-btn'])
      expect(await pointer(pressed), pressed).toBe('pointer none');
    // What is only shown, and is no text to mark: a track's name, a label, a stage that can't be gone to, the
    // level of a track, the timeline (a click in it moves playback, as in any such program: no hand for that)
    for (const shown of ['.w-tl-rows .c-tr-name', '.w-cols span', '.c-stage', '.c-tr-lvl .num', '[data-gk="timeline"]', '.w-top .w-pos', '.c-act-what'])
      expect(await pointer(shown), shown).toBe('default none');
    // The master has no solo: its S is not for now, and says so under the pointer too
    expect(await pointer('.w-tl-rows .c-tr:last-child .c-btn.is-disabled')).toBe('default none');
  });

  test('after any command, the window shows what the engine has', async () => {
    await done('track.update', { trackId: bassId, name: 'Bass DI' });
    await until('the new name', trackNames, (names) => names[0] === 'Bass DI');

    const { track } = await done('track.create', { kind: 'audio', name: 'Vocal', index: 0 });
    await until('the new track, first', trackNames, (names) => names.join() === 'Vocal,Bass DI,Drums,Master');

    await done('track.setLocked', { trackId: track.id, locked: true });
    await done('track.setMute', { trackId: track.id, mute: true });
    // "As is" shows on its switch. A mute that is part of the mix is not the M button, which is for listening only
    await until('the switch to be on', () => header('Vocal').getByRole('switch').getAttribute('aria-checked'), (on) => on === 'true');
    expect(await header('Vocal').getByRole('button', { name: 'Mute Vocal, for listening only' }).getAttribute('aria-pressed')).toBe('false');

    await done('project.setTempo', { bpm: 122.5 });
    await done('project.setKey', { key: { tonic: 'G', mode: 'minor' } });
    await until('the tempo', () => text('tempo'), (value) => value === '122.5 bpm');
    expect(await text('key')).toBe('G minor');

    // A device on a track
    await done('plugin.insert', { trackId: bassId, type: 'eq', parameters: { 'band2.on': true, 'band2.gainDb': -3 } });

    // A batch, and its undo
    await done('batch.apply', { commands: [{ command: 'track.delete', params: { trackId: track.id } }, { command: 'track.create', params: { kind: 'return', name: 'Room' } }] });
    await until('the batch', trackNames, (names) => names.join() === 'Bass DI,Drums,Room,Master');
    await done('history.undo');
    await until('the batch taken back', trackNames, (names) => names.join() === 'Vocal,Bass DI,Drums,Master');

    // The revision the window holds is the engine's
    const { summary } = await done('project.getState');
    expect(await page.locator('[data-gk="frame"]').getAttribute('data-revision')).toBe(String(summary!.revision));
  });

  test('a refused command comes back with the reason, and changes nothing on screen', async () => {
    const answer = await command('track.setVolume', { trackId: bassId, volumeDb: 40 });
    expect(answer).toMatchObject({ ok: false, refusal: { reason: 'INVALID', data: { at: '/volumeDb' } } });
    expect(await trackNames()).toEqual(['Vocal', 'Bass DI', 'Drums', 'Master']);
  });

  test('the window is the user\'s hand and nothing else: it can\'t pose as the AI, nor name a place on the disk', async () => {
    // The first track is marked "leave as is". The AI may not touch it, the user may. A page that says it is the AI
    // is still the user.
    const posing = await page.evaluate(
      (trackId) => (globalThis as unknown as { gk: { command(name: string, params: unknown): Promise<{ ok: boolean }> } }).gk.command('track.setVolume', { trackId, volumeDb: -3, meta: { source: 'agent' } }),
      (await done('project.getState', { detail: 'full' })).project!.tracks[0]!.id,
    );
    expect(posing.ok).toBe(true);
    const log = await done('history.list');
    expect(log.entries[0]).toMatchObject({ command: 'track.setVolume', source: 'user' }); // the newest comes first

    const before = { assets: (await done('asset.list')).assets.length, tracks: await trackNames() };
    for (const [name, params] of [
      ['project.open', { folder: project }],
      ['project.create', { folder: join(folder, 'Other'), name: 'Other' }],
      ['asset.import', { path: join(folder, 'tone.wav') }],
      ['render.export', { path: join(folder, 'out.wav') }],
      // Nor inside a batch, where the engine would take a file by its path as from anyone: alone, behind a command
      // that is allowed, or with a path on another computer that the engine would go and ask
      ['batch.apply', { commands: [{ command: 'asset.import', params: { path: join(folder, 'tone.wav') } }] }],
      ['batch.apply', { commands: [{ command: 'track.create', params: { kind: 'audio', name: 'Decoy' } }, { command: 'asset.import', params: { path: '\\\\made-up-host\\share\\x.wav' } }] }],
      ['batch.apply', { commands: [{ command: 'project.open', params: { folder: project } }] }],
    ] as const) {
      const answer = await command(name, params as never);
      expect(answer, name).toMatchObject({ ok: false, refusal: { message: 'The window does not choose places on the disk.' } });
    }
    // Refused before the engine saw any of it: no file came in, and the command that stood before it did nothing
    expect({ assets: (await done('asset.list')).assets.length, tracks: await trackNames() }).toEqual(before);

    const unknown = await page.evaluate(() => (globalThis as unknown as { gk: { command(name: string, params: unknown): Promise<unknown> } }).gk.command('probe.load', { path: 'x' }));
    expect(unknown).toMatchObject({ ok: false, refusal: { message: 'That is not a command.' } });
  });

  test('playback is followed: the place moves while it plays, and stands when it stops', async () => {
    await done('transport.play');
    await until('playback to show', () => down('Play'), (is) => is);
    await until('the place to move', () => text('time'), (value) => value >= '0:00.4');
    expect(await text('bar')).toMatch(/^1\.[1-4]$/);

    await done('transport.stop');
    await until('playback to stop', () => down('Play'), (is) => !is);
    const stoodAt = await text('time');
    await sleep(300);
    expect(await text('time')).toBe(stoodAt);
    await done('transport.seek', { at: { bar: 3 } });
    await until('the place', () => text('bar'), (value) => value === '3.1');
  });

  test('the transport buttons work the engine: play, stop and back to the start, by click and by key', async () => {
    const playing = async (): Promise<boolean> => (await done('transport.get')).playing;

    await button('Play').click();
    await until('the engine to play', playing, (is) => is);
    await until('the button to stay down', () => down('Play'), (is) => is);
    await until('the place to move', () => text('time'), (value) => value >= '0:03.5'); // it stood at bar 3
    await until('the meter to light', lit, (steps) => steps > 5);
    // The highest level since playback started; or, once the engine has measured the mix, its true peak, which
    // can be there first when the computer is busy
    await until('the highest level to show', () => text('peak'), (value) => /^\u2212\d+\.\d dB(TP)?$/.test(value));

    await button('Stop').click();
    await until('the engine to stop', playing, (is) => !is);
    await until('the button to come up', () => down('Play'), (is) => !is);
    const stoodAt = await text('time');
    expect(stoodAt).not.toBe('0:00.0');
    // The meter is dark, and the highest level stays to be read
    await until('the meter to go dark', lit, (steps) => steps === 0);
    expect(await text('peak')).toMatch(/^\u2212\d+\.\d dB(TP)?$/);

    // Stop, where playback already stands, goes back to the start
    await button('Stop').click();
    await until('the start', () => text('time'), (value) => value === '0:00.0');
    expect(await text('bar')).toBe('1.1');

    // By keyboard: Enter on the button, and Space wherever no part takes keys of its own. Space starts or stops by
    // what the window shows, and the window hears of a change a moment after the engine has made it. So each
    // press waits until the window shows what the press before it did: one that came sooner asked for the same
    // again, and nothing played.
    const shownPlaying = (): Promise<boolean> => until('the button to stay down', () => down('Play'), (is) => is);
    const shownStopped = (): Promise<boolean> => until('the button to come up', () => down('Play'), (is) => !is);
    await button('Play').focus();
    await page.keyboard.press('Enter');
    await until('the engine to play', playing, (is) => is);
    await shownPlaying();
    await page.locator('.w-detail').click();
    await page.keyboard.press('Space');
    await until('the engine to stop', playing, (is) => !is);
    await shownStopped();
    await page.keyboard.press('Space');
    await until('the engine to play', playing, (is) => is);
    await shownPlaying();
    await page.keyboard.press('Space');
    await until('the engine to stop', playing, (is) => !is);
    await shownStopped();
  });

  test('the level shown is what goes out: the master turned down 12 dB shows 12 dB less', async () => {
    // The true peak of the whole mix, as the engine measures it a moment after each change
    const shown = async (): Promise<number> => decibels(await text('peak'));
    await until('a true peak to show', () => text('peak'), (value) => value.endsWith(' dBTP'), 60000);
    await page.locator('[data-measuring="yes"]').waitFor({ state: 'detached', timeout: 60000 });
    const before = await shown();
    expect(before).toBeLessThan(0);
    expect(before).toBeGreaterThan(-30);
    const master = (await done('project.getState', { detail: 'full' })).project!.tracks.at(-1)!.id;
    await done('track.setVolume', { trackId: master, volumeDb: -12 });
    await until('12 dB less', shown, (value) => Math.abs(value - (before - 12)) < 0.2, 60000);
    await done('history.undo');
    await until('the level as it was', shown, (value) => Math.abs(value - before) < 0.2, 60000);
  });

  test('Loop plays the section playback stands in round and round, or the whole song, and is taken away again', async () => {
    const loop = async () => (await done('transport.get')).loop;

    // No sections: the whole song
    await done('transport.seek', { at: { seconds: 2 } });
    await button('Loop').click();
    expect(await until('the loop', loop, (range) => range !== null)).toMatchObject({ fromSeconds: 0, toSeconds: 20 });
    await until('the button to stay down', () => down('Loop'), (is) => is);
    await button('Loop').click();
    await until('the loop to go', loop, (range) => range === null);
    await until('the button to come up', () => down('Loop'), (is) => !is);

    // With a section under the place: that section, from its first bar to the bar after its last
    await done('section.create', { name: 'Verse', startBar: 3, lengthBars: 2 });
    await done('transport.seek', { at: { bar: 3, beat: 2 } });
    await until('the place', () => text('bar'), (value) => value === '3.2');
    await button('Loop').click();
    expect(await until('the loop', loop, (range) => range !== null)).toMatchObject({ fromBeats: 8, toBeats: 16 });

    // Played, it stays inside: bars 3 and 4, for longer than they last (under 4 seconds at 122.5 bpm)
    await button('Play').click();
    const seen = new Set<string>();
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      seen.add((await text('bar')).split('.')[0]!);
      await sleep(50);
    }
    expect([...seen].sort()).toEqual(['3', '4']);
    await button('Stop').click();
    await button('Loop').click();
    await until('the loop to go', loop, (range) => range === null);
    await done('history.undo'); // the section
  });

  test('killing the engine leaves the window alone; the engine comes back with the project as it was', async () => {
    const before = await trackNames();
    const first = (await engine()).pid;
    expect(alive(first)).toBe(true);
    const killedAt = Date.now();
    process.kill(first);

    // the window is still there, says what happened, and still shows the project
    await until('the window to notice', engine, (state) => state.pid !== first);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    expect(await trackNames()).toEqual(before);

    const back = await until('the engine to be ready again', engine, (state) => state.phase === 'ready');
    const backAfter = Date.now() - killedAt;
    expect(back.pid).not.toBe(first);
    expect(alive(back.pid)).toBe(true);
    expect(alive(first)).toBe(false);
    expect(back.restarts).toBe(1);
    expect(backAfter).toBeLessThan(10_000); // SPEC section 7's target
    console.log(`engine back ${backAfter} ms after the kill`);

    // the project is the one from before, and the window follows the new engine
    expect(await trackNames()).toEqual(before);
    expect(await text('tempo')).toBe('122.5 bpm');
    await done('track.update', { trackId: bassId, name: 'Bass again' });
    await until('a change through the new engine', trackNames, (names) => names.includes('Bass again'));
    // The buttons work the new engine
    await button('Play').click();
    await until('playback to show', () => down('Play'), (is) => is);
    await button('Stop').click();
    await until('playback to stop', () => down('Play'), (is) => !is);
    expect(pageErrors).toEqual([]);
  });

  // Second to last: after a navigation that was stopped, Playwright goes on waiting for it and the page can no
  // longer be driven. From here on the main process is asked instead.
  test('the page can neither open a window nor go elsewhere', async () => {
    enginePid = (await engine()).pid;
    // The page's own window, which this file's types do not know: it is checked as Node code
    type PageWindow = { open(url: string): unknown; location: { href: string } };
    expect(await page.evaluate(() => (globalThis as unknown as PageWindow).open('https://example.com') === null)).toBe(true);
    await page.evaluate(() => {
      (globalThis as unknown as PageWindow).location.href = 'https://example.com/';
    });
    await sleep(500);
    const after = await app.evaluate(({ BrowserWindow }) => ({
      windows: BrowserWindow.getAllWindows().length,
      url: BrowserWindow.getAllWindows()[0]!.webContents.getURL(),
    }));
    expect(after.windows).toBe(1);
    expect(after.url).toMatch(/^file:.*dist\/window\/index\.html$/);
  });

  test('closing the app takes the engine with it', async () => {
    const pid = enginePid;
    expect(alive(pid)).toBe(true);
    await app.close();
    const end = Date.now() + 10000;
    while (alive(pid) && Date.now() < end) await sleep(50);
    expect(alive(pid)).toBe(false);
  });
});
