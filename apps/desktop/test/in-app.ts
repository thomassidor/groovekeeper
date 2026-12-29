// What the tests that drive the app through Playwright share: starting it on a project, asking the engine through
// the page's own bridge, waiting, and holding a part of the window against its kept picture.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
 */
export async function launch(options: { project: string; userData: string; engine: string }): Promise<Running> {
  const app = await electron.launch({
    executablePath: electronProgram(),
    args: [appFolder, `--user-data-dir=${options.userData}`, '--force-device-scale-factor=1', '--disable-lcd-text'],
    env: { ...(process.env as Record<string, string>), GK_ENGINE: options.engine, GK_ENGINE_DEVICE: 'clock', GK_OPEN_PROJECT: options.project },
  });
  const page = await app.firstWindow();
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  return { app, page, pageErrors };
}

/** A command, sent as the page sends one: through its bridge, as the user. */
export function command<K extends keyof Commands>(page: Page, name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>> {
  return page.evaluate(([n, p]) => (globalThis as unknown as { gk: Bridge }).gk.command(n as never, p as never), [name, params ?? {}] as const) as Promise<Answer<Commands[K]['result']>>;
}

/** A command that has to go through. */
export async function done<K extends keyof Commands>(page: Page, name: K, params?: FromPage<K>): Promise<Commands[K]['result']> {
  const answer = await command(page, name, params);
  if (!answer.ok) throw new Error(`${name} was refused: ${answer.refusal.message}`);
  return answer.value;
}

/**
 * Holds a part of the window against its kept picture (apps/desktop/screenshots/<system>). GK_UPDATE_SHOTS=1 keeps
 * the new one. Where none is kept for this system, the new one goes to out/shots to be looked at.
 */
export async function looksAsKept(page: Page, name: string, selector: string): Promise<void> {
  await page.mouse.move(0, 0);
  const shot = await page.locator(selector).screenshot({ animations: 'disabled', caret: 'hide' });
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
