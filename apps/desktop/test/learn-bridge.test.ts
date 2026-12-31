// The window asks the app to listen to a plugin, is told how far it is, and finds what was learned with the plugin
// afterwards. There is no screen for this yet: the page's own bridge is used as a screen will use it.
// Driven through Playwright; the engines run with "--device clock", so nothing is heard.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { jobDone } from '../../../packages/agent/src/index.ts';
import { EngineClient, startEngine, type Meta } from '../../../packages/protocol/src/index.ts';
import { testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import type { LearnView } from '../src/learn-view.ts';
import type { Bridge } from '../src/window/bridge.ts';
import { engineProgram } from './find-engine.ts';
import { command, done, launch, until, type Running } from './in-app.ts';

const user: Meta = { source: 'user' };

describe.skipIf(!engineProgram || !testPluginFolder)('learning a plugin, asked for from the window', () => {
  let folder: string;
  let running: Running;
  let plugin: string;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-learn-bridge-'));
    const plugins = join(folder, 'plugins');
    cpSync(join(testPluginFolder!, 'GK Test Gain.vst3'), join(plugins, 'GK Test Gain.vst3'), { recursive: true });

    // An engine of the test's finds the plugin and keeps that where the app's engine will look
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    expect((await jobDone(client, user, () => client.command('plugin.scan', { meta: user, folders: [plugins] }))).stage).toBe('done');
    plugin = (await client.command('plugin.list', { meta: user })).plugins[0]!.id;
    client.close();
    await own.stop();

    running = await launch({ userData: join(folder, 'user'), engine: engineProgram!, projects: join(folder, 'projects'), plugins });
    await until('the engine to answer', () => command(running.page, 'plugin.list'), (answer) => answer.ok, 30000);
  }, 180000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  test('the page starts it, is told how far it is, and what was learned is with the plugin', async () => {
    const { page } = running;
    expect(await page.evaluate(() => (globalThis as unknown as { gk: Bridge }).gk.learn())).toEqual({ running: false, items: [] });
    await page.evaluate(() => {
      const told: LearnView[] = [];
      (globalThis as unknown as { told: LearnView[] }).told = told;
      (globalThis as unknown as { gk: Bridge }).gk.onLearn((view) => told.push(view));
    });

    await page.evaluate((id) => (globalThis as unknown as { gk: Bridge }).gk.learnAct({ do: 'start', plugins: [id] }), plugin);
    const end = await until('the learning to end', () => page.evaluate(() => (globalThis as unknown as { gk: Bridge }).gk.learn()), (view) => !view.running && view.items.length > 0, 120000);
    expect(end.items).toEqual([{ plugin, name: 'GK Test Gain', state: 'done', done: 6, of: 6, parameter: '', problem: null }]);

    const told = await page.evaluate(() => (globalThis as unknown as { told: LearnView[] }).told);
    expect(told.some((view) => view.running && view.items[0]?.state === 'listening' && view.items[0].parameter === 'Drive')).toBe(true);
    expect(told.at(-1)).toEqual(end);

    const { profile } = await done(page, 'plugin.getProfile', { plugin });
    expect(profile.learned).toMatchObject({ method: 'listening-1', stale: false, heard: ['level'], left: 1 });
  }, 180000);
});
