// What the tests that drive the app through Playwright share: starting it on a project, asking the engine through
// the page's own bridge, waiting, and holding a part of the window against its kept picture.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { expect } from 'vitest';
import { pixelsApart, readPng } from '../../../packages/design/test/png.ts';
import type { Commands } from '../../../packages/protocol/src/index.ts';
import type { Answer, Bridge, FromPage } from '../src/window/bridge.ts';

export const appFolder = resolve(import.meta.dirname, '..');
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;
const keptShots = join(appFolder, 'screenshots', process.platform);
const newShots = join(appFolder, 'out', 'shots', process.platform);

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Reads until what is read is as wanted, and gives it back. */
export async function until<T>(what: string, read: () => Promise<T>, wanted: (value: T) => boolean, timeout = 15000): Promise<T> {
  const end = Date.now() + timeout;
  let value = await read();
  while (!wanted(value)) {
    if (Date.now() > end) throw new Error(`Waited ${timeout} ms for ${what}. It is still ${JSON.stringify(value)}.`);
    await sleep(40);
    value = await read();
  }
  return value;
}

export interface Running {
  app: ElectronApplication;
  page: Page;
  /** What went wrong in the page, as it says it. */
  pageErrors: string[];
}

/**
 * The built app with a project open, its window at the design's small size, and its engine on the clock.
 * `userData`: where the app keeps what is its own, and its engine the plugins it has found. A folder of the test's,
 * so that nothing of the person's is read or changed.
 * `video`: a folder to record the window into, as a film. It is whole once the app is closed (see `keepVideo`).
 * `packaged`: the program of the app as it is installed, in place of Electron with the sources. It brings its own
 * engine and takes no other, so `engine` is not used then.
 */
export async function launch(options: { project?: string; userData: string; engine: string; projects?: string; video?: string; plugins?: string; packaged?: string }): Promise<Running> {
  const app = await electron.launch({
    executablePath: options.packaged ?? electronProgram(),
    args: [...(options.packaged ? [] : [appFolder]), `--user-data-dir=${options.userData}`, '--force-device-scale-factor=1', '--disable-lcd-text'],
    ...(options.video ? { recordVideo: { dir: options.video, size: { width: 1280, height: 800 } } } : {}),
    env: {
      ...(process.env as Record<string, string>), GK_ENGINE: options.engine, GK_ENGINE_DEVICE: 'clock', GK_TEST_DOOR: '1',
      // Without a project the app starts on its welcome page. New projects go where the test says, never into the person's documents.
      GK_OPEN_PROJECT: options.project ?? '',
      GK_PROJECTS_DIR: options.projects ?? join(options.userData, 'projects'),
      // A scan for plugins looks where the test says, and nowhere if it says nothing: never in the system's own
      // folders, where the plugins of whoever owns this computer are.
      GK_PLUGIN_FOLDERS: options.plugins ?? join(options.userData, 'no plugins'),
    },
  });
  // An app whose window never comes is not left running behind a test that has given up on it
  const page = await app.firstWindow({ timeout: 45000 }).catch(async (error: unknown) => {
    await app.close().catch(() => {});
    throw error;
  });
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  // A click that cannot land says why, before the test's own time is up: Playwright's usual wait is as long as a test's
  page.setDefaultTimeout(20000);
  started = app;
  return { app, page, pageErrors };
}

/** A command, sent as the page sends one: through its bridge, as the user. */
export function command<K extends keyof Commands>(page: Page, name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>> {
  const asked = page.evaluate(([n, p]) => (globalThis as unknown as { gk: Bridge }).gk.command(n as never, p as never), [name, params ?? {}] as const) as Promise<Answer<Commands[K]['result']>>;
  return answeredInTime(asked, `${name} (through the window)`);
}

/** The app a test last started: asked where a command got stuck, should one never be answered. */
let started: ElectronApplication | null = null;

/**
 * A command that is never answered says which one it was, well before the test's own time is up, and what the app's
 * main process knows of where it got stuck.
 */
function answeredInTime<T>(asked: Promise<T>, what: string, seconds = 20): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const found = started
        ? Promise.race([
            started.evaluate(() => (globalThis as unknown as { gkDiagnose: () => Promise<unknown> }).gkDiagnose()).then((known) => JSON.stringify(known)),
            new Promise<string>((resolve) => setTimeout(() => resolve('the main process did not answer either, within 8 seconds'), 8000)),
          ]).catch((error: unknown) => `asking the main process failed: ${String(error)}`)
        : Promise.resolve('no app to ask');
      void found.then((known) => reject(new Error(`${what} was not answered within ${seconds} seconds. What the main process knows: ${known}`)));
    }, seconds * 1000);
  });
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

/** A command that has to go through. */
export async function done<K extends keyof Commands>(page: Page, name: K, params?: FromPage<K>): Promise<Commands[K]['result']> {
  const answer = await command(page, name, params);
  if (!answer.ok) throw new Error(`${name} was refused: ${answer.refusal.message}`);
  return answer.value;
}

/**
 * What the system's dialog for a folder answers from now on, in place of the dialog: a test has nobody to pick one.
 * null: as if it was closed without picking.
 */
export async function pickNext(app: ElectronApplication, folder: string | null): Promise<void> {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({ canceled: picked === null, filePaths: picked === null ? [] : [picked] })) as unknown as typeof dialog.showOpenDialog;
  }, folder);
}

/** Chooses an item of the app's menu, by the id it has there. */
export async function menu(app: ElectronApplication, id: string): Promise<void> {
  // What is run in the main process lands in the middle of whatever runs there (see the doors in main.ts): the
  // item is only pressed once that has run to its end
  await app.evaluate(async ({ Menu }, item) => {
    await (globalThis as unknown as { gkLanded: () => Promise<void> }).gkLanded();
    Menu.getApplicationMenu()!.getMenuItemById(item)!.click();
  }, id);
}

/** Who the AI of a test is: one run, as the engine's log keeps it. */
export const testRun = 'run_test00000001';

/**
 * A command sent as the AI would send one, with its reason: through the app's main process, by the door it opens
 * for tests. It has to go through.
 */
export async function asAi<K extends keyof Commands>(app: ElectronApplication, name: K, params: FromPage<K>, reason: string): Promise<Commands[K]['result']> {
  const asked = app.evaluate(
    (_electron, [n, p]) => (globalThis as unknown as { gkDoor: (name: string, params: unknown) => Promise<unknown> }).gkDoor(n, p),
    [name, { ...params, meta: { source: 'agent', runId: testRun, reason } }] as const,
  );
  const answer = (await answeredInTime(asked, `${name} (as the AI)`)) as Answer<Commands[K]['result']>;
  if (!answer.ok) throw new Error(`${name} was refused: ${answer.refusal.message}`);
  return answer.value;
}

/** Waits until the window has measured what it shows of the project as it stands. */
export async function measured(page: Page, timeoutMs = 60000): Promise<void> {
  await page.locator('[data-measuring="yes"]').waitFor({ state: 'detached', timeout: timeoutMs });
}

/**
 * Holds a part of the window against its kept picture (apps/desktop/screenshots/<system>). GK_UPDATE_SHOTS=1 keeps
 * the new one. Where none is kept for this system, the new one goes to out/shots to be looked at.
 * `first` is done just before the picture is taken.
 */
export async function looksAsKept(page: Page, name: string, selector: string, first?: () => Promise<void>, covered: string[] = []): Promise<void> {
  await page.mouse.move(0, 0);
  await first?.();
  // What the window shows of loudness and spectrum comes a moment after the project: the picture is of the window
  // when it has them
  await measured(page);
  // `covered`: parts that show what was measured while the test ran, which is never twice the same. They are
  // painted over with the ground colour.
  const shot = await page.locator(selector).screenshot({ animations: 'disabled', caret: 'hide', mask: covered.map((part) => page.locator(part)), maskColor: '#0E0F11' });
  const file = join(keptShots, `${name}.png`);
  const write = (into: string): void => {
    mkdirSync(into, { recursive: true });
    writeFileSync(join(into, `${name}.png`), shot);
  };
  if (process.env.GK_UPDATE_SHOTS === '1') return write(keptShots);
  if (!existsSync(file)) return write(newShots);
  const now = readPng(shot);
  const { count, where } = pixelsApart(now, readPng(readFileSync(file)), 40);
  const same = count <= now.width * now.height * 0.002;
  if (!same) write(newShots);
  expect(same, `${name} no longer looks like its kept picture: ${count} of ${now.width * now.height} pixels differ, ${where}. The new one is in ${newShots}.`).toBe(true);
}

/** A tone that swells and falls, so many bars long, as a 16-bit WAV. Made up: nothing is recorded. */
export function writeTone(file: string, bpm: number, bars = 4, hz = 196): void {
  const sampleRate = 48000;
  const frames = Math.round(((bars * 4 * 60) / bpm) * sampleRate);
  const data = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    const value = Math.round(Math.sin((2 * Math.PI * hz * f) / sampleRate) * (0.35 + 0.3 * Math.sin((f / frames) * Math.PI)) * Math.min(1, f / 480, (frames - 1 - f) / 480) * 32767);
    data.writeInt16LE(value, f * 4);
    data.writeInt16LE(value, f * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}

/**
 * Before a picture is taken: every time of day the window shows is written as one that never changes, so that the
 * picture is the same whenever the test runs. Only the page as it is drawn now is touched.
 */
export async function stillTimes(page: Page, selector: string): Promise<void> {
  await page.locator(selector).evaluateAll((all) => {
    for (const one of all) one.textContent = (one.textContent ?? '').replace(/\d\d:\d\d/, '14:31');
  });
}

/**
 * Before a picture is taken: every place on the disk the page shows is written as one that never changes. The
 * test's folders have a new name each time it runs.
 */
export async function stillPaths(page: Page, folder: string, as: string): Promise<void> {
  // As text, since this file is checked as a program for Node, which knows no page
  await page.evaluate(`(() => {
    const [from, to] = ${JSON.stringify([folder, as])};
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.nodeValue.includes(from)) node.nodeValue = node.nodeValue.split(from).join(to);
  })()`);
}

/**
 * Closes the app and keeps the film of its window (see `launch`) as apps/desktop/out/video/<system>/<name>.webm.
 * Gives back where it is, or null if nothing was recorded.
 */
export async function closeAndKeepVideo(running: Running, name: string): Promise<string | null> {
  const video = running.page.video();
  await running.app.close();
  if (!video) return null;
  const into = join(appFolder, 'out', 'video', process.platform);
  mkdirSync(into, { recursive: true });
  const file = join(into, `${name}.webm`);
  copyFileSync(await video.path(), file);
  return file;
}
