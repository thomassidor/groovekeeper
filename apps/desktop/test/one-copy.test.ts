// One running copy of the app. Two would share the app's own folder and could open one project with two engines.
// A second start, on the same folder of the app's own, ends by itself, and the copy that runs is told and comes to
// the front. Both are the real app; the engine is on the clock, so nothing sounds.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine } from '../../../packages/protocol/src/index.ts';
import { engineProgram } from '../../../packages/protocol/test/find-engine.ts';
import { projectFileEnding } from '../src/project-file.ts';
import { appFolder, launch, until, type Running } from './in-app.ts';

const built = existsSync(join(appFolder, 'dist', 'window', 'index.html'));
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;

describe.skipIf(!engineProgram || !built)('one running copy of the app', () => {
  let folder: string;
  let running: Running;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-one-copy-'));
    running = await launch({ userData: join(folder, 'user'), engine: engineProgram! });
    await running.page.locator('[data-gk="page"][data-at="welcome"]').waitFor({ timeout: 30000 });
  }, 120000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('a second start ends by itself, and the first window comes to the front', async () => {
    const { app } = running;
    // The first copy counts how often it is told of another start, and its window is put away: so that it shows
    // whether it is brought back. (Where the system puts no window away, as on a build machine without a desktop,
    // only the telling is looked at.)
    const away = await app.evaluate(async ({ app: first, BrowserWindow }) => {
      const kept = globalThis as unknown as { gkOtherStarts: number };
      kept.gkOtherStarts = 0;
      first.on('second-instance', () => void kept.gkOtherStarts++);
      const window = BrowserWindow.getAllWindows()[0]!;
      window.minimize();
      for (let waited = 0; waited < 2000 && !window.isMinimized(); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
      return window.isMinimized();
    });

    // The second copy: the same program on the same folder of the app's own, started as anyone starts it
    const second = spawn(electronProgram(), [appFolder, `--user-data-dir=${join(folder, 'user')}`], {
      stdio: 'ignore',
      env: {
        ...(process.env as Record<string, string>), GK_ENGINE: engineProgram!, GK_ENGINE_DEVICE: 'clock', GK_OPEN_PROJECT: '',
        GK_PROJECTS_DIR: join(folder, 'user', 'projects'), GK_PLUGIN_FOLDERS: join(folder, 'user', 'no plugins'),
      },
    });
    const ended = await new Promise<number | string | null>((resolve) => {
      const late = setTimeout(() => resolve('it was still running after 30 seconds'), 30000);
      second.once('exit', (code) => {
        clearTimeout(late);
        resolve(code);
      });
      second.once('error', (error) => {
        clearTimeout(late);
        resolve(`it could not be started: ${error.message}`);
      });
    });
    if (typeof ended === 'string') second.kill();
    expect(ended).toBe(0);

    await until('the first copy to be told', () => app.evaluate(() => (globalThis as unknown as { gkOtherStarts: number }).gkOtherStarts), (told) => told === 1);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    if (away) await until('the window to be back', () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized()), (minimised) => !minimised);
    // The first copy goes on as it was
    await running.page.locator('[data-gk="page"][data-at="welcome"]').waitFor({ timeout: 10000 });
    expect(running.pageErrors).toEqual([]);
  }, 90000);

  test("a second start on a project's file: the copy that runs opens that project", async () => {
    // A project made by an engine of the test's, with the file a double-click starts the app on
    const project = join(folder, 'Paper Boat');
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'other engine') });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: { source: 'user' }, folder: project, name: 'Paper Boat', bpm: 100 });
    client.close();
    await own.stop();
    const file = join(project, `Paper Boat${projectFileEnding}`);
    writeFileSync(file, 'A project file.\n');

    // Which pages the window shows from here on, in their order
    // (As words: the test is not written for a page, and knows no document)
    await running.page.evaluate(`(() => {
      const shown = [];
      window.gkShown = shown;
      const note = () => {
        const at = document.querySelector('[data-gk="page"]')?.getAttribute('data-at') ?? (document.querySelector('[data-gk="frame"]') ? 'project' : '');
        if (at && shown.at(-1) !== at) shown.push(at);
      };
      note();
      new MutationObserver(note).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-at'] });
    })()`);

    // As the system starts the app when the file is double-clicked: the file is the last word
    const second = spawn(electronProgram(), [appFolder, `--user-data-dir=${join(folder, 'user')}`, file], {
      stdio: 'ignore',
      env: {
        ...(process.env as Record<string, string>), GK_ENGINE: engineProgram!, GK_ENGINE_DEVICE: 'clock', GK_OPEN_PROJECT: '',
        GK_PROJECTS_DIR: join(folder, 'user', 'projects'), GK_PLUGIN_FOLDERS: join(folder, 'user', 'no plugins'),
      },
    });
    const ended = await new Promise<number | string | null>((resolve) => {
      const late = setTimeout(() => resolve('it was still running after 30 seconds'), 30000);
      second.once('exit', (code) => (clearTimeout(late), resolve(code)));
      second.once('error', (error) => (clearTimeout(late), resolve(`it could not be started: ${error.message}`)));
    });
    if (typeof ended === 'string') second.kill();
    expect(ended).toBe(0);

    // The copy that runs is on the project, by its name, and there is still one window and one project file
    await running.page.locator('[data-gk="project-name"]').waitFor({ timeout: 30000 });
    await until('the project to be named', () => running.page.locator('[data-gk="project-name"]').textContent(), (name) => name === 'Paper Boat');
    expect(await running.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    // On the way it said which project it was opening
    expect(await running.page.evaluate('window.gkShown')).toEqual(['welcome', 'opening', 'project']);
    expect(readdirSync(project).filter((one) => one.endsWith(projectFileEnding))).toEqual([`Paper Boat${projectFileEnding}`]);
    expect(running.pageErrors).toEqual([]);
  }, 120000);
});
