// The whole app: Electron starts, the window opens and shows the project the engine has, follows every change, and
// stays when the engine is killed. Driven through Playwright. The engine runs with "--device clock", so no sound card.
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Commands, type Meta } from '../../../packages/protocol/src/index.ts';
import { writeTone } from '../../../packages/protocol/test/tone.ts';
import type { Answer, Bridge, FromPage } from '../src/window/bridge.ts';
import { engineProgram } from './find-engine.ts';

const appFolder = resolve(import.meta.dirname, '..');
// The electron package's main export is the path of the program it downloaded. Asked for only when the tests
// run: where they are skipped, the program need not be there.
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;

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
  const trackNames = (): Promise<string[]> => page.locator('[data-gk="track-name"]').allTextContents();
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
    await build({ configFile: join(appFolder, 'vite.config.ts') });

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
      args: [appFolder],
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
    expect(inPage).toEqual({ require: 'undefined', process: 'undefined', gk: ['command', 'engineState', 'onEngineState', 'onEvent', 'onMeter'] });
  });

  test('API keys in the environment are gone before anything starts', async () => {
    const keys = await app.evaluate(() => [process.env.ANTHROPIC_API_KEY ?? null, process.env.ANTHROPIC_AUTH_TOKEN ?? null]);
    expect(keys).toEqual([null, null]);
  });

  test('the window shows the project the engine has, in the design\'s own type', async () => {
    expect(await page.title()).toBe('Groovekeeper');
    expect(await text('tempo')).toBe('96 BPM');
    expect(await text('time-signature')).toBe('4/4');
    expect(await text('key')).toBe('not set');
    expect(await trackNames()).toEqual(['Bass', 'Drums', 'Master']);
    expect(await page.locator('[data-gk="track-notes"]').allTextContents()).toEqual(['bus', 'master']);
    expect(await page.locator('[data-gk="lane"]').first().textContent()).toBe('1 clip');
    expect(await text('bar')).toBe('1.1');
    expect(await text('time')).toBe('0:00.0');
    expect(await text('playback')).toBe('stopped');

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
        topBar: box('.top-bar').height,
        agentPanel: box('.agent-panel').width,
        trackName: box('.track-name').width,
        detailPanel: box('.detail-panel').height,
        row: box('.track-row').height,
      };
    })()`)) as { family: string };
    expect(look).toMatchObject({ grotesk: true, mono: true, background: 'rgb(14, 15, 17)', topBar: 52, agentPanel: 344, trackName: 224, detailPanel: 236, row: 33 });
    expect(look.family).toContain('Space Grotesk');
    expect(pageErrors).toEqual([]);
  });

  test('after any command, the window shows what the engine has', async () => {
    await done('track.update', { trackId: bassId, name: 'Bass DI' });
    await until('the new name', trackNames, (names) => names[0] === 'Bass DI');

    const { track } = await done('track.create', { kind: 'audio', name: 'Vocal', index: 0 });
    await until('the new track, first', trackNames, (names) => names.join() === 'Vocal,Bass DI,Drums,Master');

    await done('track.setLocked', { trackId: track.id, locked: true });
    await done('track.setMute', { trackId: track.id, mute: true });
    await until('the notes on it', () => page.locator('[data-gk="track-notes"]').first().textContent(), (notes) => notes === 'left as is, muted');

    await done('project.setTempo', { bpm: 122.5 });
    await done('project.setKey', { key: { tonic: 'G', mode: 'minor' } });
    await until('the tempo', () => text('tempo'), (value) => value === '122.5 BPM');
    expect(await text('key')).toBe('G minor');

    // A device on a track
    await done('plugin.insert', { trackId: bassId, type: 'eq', parameters: { 'band2.on': true, 'band2.gainDb': -3 } });
    await until('the device to be counted', () => page.locator(`[data-track-id="${bassId}"] [data-gk="lane"]`).textContent(), (lane) => lane === '1 clip1 device');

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

    for (const [name, params] of [
      ['project.open', { folder: project }],
      ['project.create', { folder: join(folder, 'Other'), name: 'Other' }],
      ['asset.import', { path: join(folder, 'tone.wav') }],
      ['render.export', { path: join(folder, 'out.wav') }],
    ] as const) {
      const answer = await command(name, params as never);
      expect(answer, name).toMatchObject({ ok: false, refusal: { message: 'The window does not choose places on the disk.' } });
    }

    const unknown = await page.evaluate(() => (globalThis as unknown as { gk: { command(name: string, params: unknown): Promise<unknown> } }).gk.command('probe.load', { path: 'x' }));
    expect(unknown).toMatchObject({ ok: false, refusal: { message: 'That is not a command.' } });
  });

  test('playback is followed: the place moves while it plays, and stands when it stops', async () => {
    await done('transport.play');
    await until('playback to show', () => text('playback'), (value) => value === 'playing');
    await until('the place to move', () => text('time'), (value) => value >= '0:00.4');
    expect(await text('bar')).toMatch(/^1\.[1-4]$/);

    await done('transport.stop');
    await until('playback to stop', () => text('playback'), (value) => value === 'stopped');
    const stoodAt = await text('time');
    await sleep(300);
    expect(await text('time')).toBe(stoodAt);
    await done('transport.seek', { at: { bar: 3 } });
    await until('the place', () => text('bar'), (value) => value === '3.1');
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
    expect(await text('tempo')).toBe('122.5 BPM');
    await done('track.update', { trackId: bassId, name: 'Bass again' });
    await until('a change through the new engine', trackNames, (names) => names.includes('Bass again'));
    await done('transport.play');
    await until('playback to show', () => text('playback'), (value) => value === 'playing');
    await done('transport.stop');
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
