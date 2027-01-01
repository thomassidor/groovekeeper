// An import that is cancelled with no project open before, in the real window with the real engine: the engine
// does not go on holding the half-made project. The app starts a new engine without one.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { engineProgram } from '../../../packages/protocol/test/find-engine.ts';
import type { EngineState } from '../src/engine-state.ts';
import type { FlowView } from '../src/flow-view.ts';
import { appFolder, command, launch, pickNext, until, writeTone, type Running } from './in-app.ts';

const built = existsSync(join(appFolder, 'dist', 'window', 'index.html'));
/** Enough takes that the import is still bringing them in when it is cancelled. */
const takes = 80;

interface Gk {
  engineState(): Promise<EngineState>;
  flow(): Promise<FlowView>;
  act(action: unknown): Promise<void>;
}

describe.skipIf(!engineProgram || !built)('a cancelled import with no project open, in the window', () => {
  let folder: string;
  let running: Running;

  const engine = (): Promise<EngineState> => running.page.evaluate(() => (globalThis as unknown as { gk: Gk }).gk.engineState());
  const shown = async (name: string): Promise<void> => {
    await running.page.locator(`[data-gk="page"][data-at="${name}"]`).waitFor({ timeout: 30000 });
  };
  const button = (name: string) => running.page.getByRole('button', { name, exact: true });

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-let-go-'));
    mkdirSync(join(folder, 'Long Night'));
    for (let take = 1; take <= takes; take++) writeTone(join(folder, 'Long Night', `guitar_${String(take).padStart(2, '0')}.wav`), 96, 1);
    running = await launch({ userData: join(folder, 'user'), projects: join(folder, 'projects'), engine: engineProgram! });
  }, 60000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('the engine lets go of what the import had made: a new engine, with no project in it', async () => {
    const { page, app } = running;
    await shown('welcome');
    const first = await until('the engine', engine, (state) => state.phase === 'ready', 30000);

    await pickNext(app, join(folder, 'Long Night'));
    await page.getByText('Start from audio files').click();
    await shown('files');
    await until('the import to be offered', () => button('Import').getAttribute('aria-disabled'), (disabled) => disabled !== 'true');
    await button('Import').click();

    // Cancelled as soon as the first take is in: the project is made by then, and most takes are still to come
    const stoppedAt = await page.evaluate(async () => {
      const gk = (globalThis as unknown as { gk: Gk }).gk;
      for (;;) {
        const { screen } = await gk.flow();
        if (screen.at !== 'working') {
          if (screen.at === 'report') return -1;
          continue;
        }
        const brought = screen.tasks[0]?.done ?? 0;
        if (brought >= 1) {
          await gk.act({ do: 'import-cancel' });
          return brought;
        }
      }
    });
    expect(stoppedAt).toBeGreaterThanOrEqual(1);
    expect(stoppedAt).toBeLessThan(takes);

    await page.locator('[data-gk="failed"]').waitFor({ timeout: 30000 });
    const half = join(folder, 'projects', 'Long Night');
    await expect(page.locator('[data-gk="failed"]').textContent()).resolves.toBe(`The import was cancelled. What was made so far is in ${half}.`);
    // What was made is not deleted
    expect(existsSync(join(half, 'commands.jsonl'))).toBe(true);

    // The page says so only once the engine is a new one, which holds nothing and is not counted as having stopped
    const now = await engine();
    expect(now).toMatchObject({ phase: 'ready', projectFolder: null, restarts: 0, message: null });
    expect(now.pid).not.toBe(first.pid);
    const asked = await command(page, 'project.getState', { detail: 'summary' });
    expect(asked.ok ? null : asked.refusal.message).toBe('No project is open.');

    await button('Back').click();
    await shown('welcome');
    await expect(page.locator('[data-gk="problem"]').count()).resolves.toBe(0);

    // And the way in works as before, in the new engine
    await pickNext(app, join(folder, 'Long Night'));
    await page.getByText('Start from audio files').click();
    await shown('files');
    await until('the import to be offered', () => button('Import').getAttribute('aria-disabled'), (disabled) => disabled !== 'true');
    await button('Import').click();
    await shown('report');
    const again = await engine();
    expect(again.pid).toBe(now.pid);
    expect(again.projectFolder).toBe(join(folder, 'projects', 'Long Night 2'));
    expect(running.pageErrors).toEqual([]);
  }, 180000);
});
