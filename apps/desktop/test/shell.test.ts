// The whole app: Electron starts, the test window opens, the engine plays, the engine is killed, the window stays
// and the engine returns. Driven through Playwright. The engine runs with "--device clock", so no sound card.
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { writeTone } from '../src/tone.ts';
import { engineProgram } from './find-engine.ts';

const appFolder = resolve(import.meta.dirname, '..');
// The electron package's main export is the path of the program it downloaded. Asked for only when the tests
// run: where they are skipped, the program need not be there.
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;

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
  let app: ElectronApplication;
  let page: Page;
  let enginePid = 0;

  const text = async (id: string): Promise<string> => (await page.locator(`#${id}`).textContent()) ?? '';
  const waitFor = async (id: string, wanted: (value: string) => boolean, timeout = 15000): Promise<void> => {
    const end = Date.now() + timeout;
    let value = await text(id);
    while (!wanted(value)) {
      if (Date.now() > end) throw new Error(`Waited ${timeout} ms for #${id}. It still reads "${value}".`);
      await sleep(50);
      value = await text(id);
    }
  };

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-shell-'));
    const tone = join(folder, 'tone.wav');
    writeTone(tone, 20);

    app = await electron.launch({
      executablePath: electronProgram(),
      args: [appFolder],
      env: {
        ...(process.env as Record<string, string>),
        GK_ENGINE: engineProgram!,
        GK_ENGINE_DEVICE: 'clock',
        GK_PROBE_FILE: tone,
        // made-up values: the app has to drop both before it starts anything
        ANTHROPIC_API_KEY: 'made-up-key-for-the-test',
        ANTHROPIC_AUTH_TOKEN: 'made-up-token-for-the-test',
      },
    });
    page = await app.firstWindow();
    await waitFor('phase', (value) => value === 'ready');
    await waitFor('file', (value) => value.endsWith('tone.wav'));
  }, 60000);

  afterAll(async () => {
    await app?.close();
    rmSync(folder, { recursive: true, force: true });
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
      return { require: typeof w.require, process: typeof w.process, engine: Object.keys(w.engine as object).sort() };
    });
    expect(inPage).toEqual({ require: 'undefined', process: 'undefined', engine: ['getState', 'onMeter', 'onState', 'play', 'position', 'stop'] });
  });

  test('API keys in the environment are gone before anything starts', async () => {
    const keys = await app.evaluate(() => [process.env.ANTHROPIC_API_KEY ?? null, process.env.ANTHROPIC_AUTH_TOKEN ?? null]);
    expect(keys).toEqual([null, null]);
  });

  test('Play plays, Stop stops', async () => {
    expect(await text('device')).toBe('clock (no sound card)');
    await page.locator('#play').click();
    await waitFor('playing', (value) => value === 'playing');
    await waitFor('position', (value) => Number(value) > 0.3);
    await waitFor('left', (value) => Number(value) > -25 && Number(value) < -15); // the tone peaks at -20 dBFS

    await page.locator('#stop').click();
    await waitFor('playing', (value) => value === 'stopped');
  });

  test('killing the engine leaves the window alone, and the engine comes back', async () => {
    await page.locator('#play').click();
    await waitFor('playing', (value) => value === 'playing');

    const first = Number(await text('pid'));
    expect(alive(first)).toBe(true);
    const killedAt = Date.now();
    process.kill(first);

    // the window is still there and still answers while the engine is away
    await waitFor('pid', (value) => value !== String(first));
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    expect(await page.title()).toBe('Groovekeeper engine test');

    await waitFor('phase', (value) => value === 'ready');
    const backAfter = Date.now() - killedAt;
    const second = Number(await text('pid'));
    expect(second).not.toBe(first);
    expect(alive(second)).toBe(true);
    expect(alive(first)).toBe(false);
    expect(await text('restarts')).toBe('1');
    expect(backAfter).toBeLessThan(10_000); // SPEC section 7's target
    console.log(`engine back ${backAfter} ms after the kill (the app's own figure: ${await text('outage')})`);

    // the file is loaded again and Play works as before
    await waitFor('file', (value) => value.endsWith('tone.wav'));
    await waitFor('playing', (value) => value === 'stopped');
    await page.locator('#play').click();
    await waitFor('playing', (value) => value === 'playing');
    await waitFor('position', (value) => Number(value) > 0.3);
    await page.locator('#stop').click();
  });

  // Second to last: after a navigation that was stopped, Playwright goes on waiting for it and the page can no
  // longer be driven. From here on the main process is asked instead.
  test('the page can neither open a window nor go elsewhere', async () => {
    enginePid = Number(await text('pid'));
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
    expect(after.url).toMatch(/^file:.*window\/index\.html$/);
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
