// Learning plugins by listening, as the app's main process does it: each plugin in an engine of its own, beside the
// one that keeps what is learned. With the test plugin, and with a copy of it that takes its engine down as soon as
// sound goes through it. Nothing here is heard: the engines run with no sound card.
import { cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { jobDone } from '../../../packages/agent/src/index.ts';
import { EngineClient, startEngine, type Meta, type RunningEngine } from '../../../packages/protocol/src/index.ts';
import { testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import type { LearnView } from '../src/learn-view.ts';
import { PluginLearner } from '../src/plugin-learner.ts';
import { engineProgram } from './find-engine.ts';
import { until } from './in-app.ts';

const user: Meta = { source: 'user' };
const nothing = 'Nothing was heard to change with the other parameters at their defaults. It may need another one switched on.';

// The test plugin under another name: by the name "GK Falls" it writes where nothing is in its hundredth block of
// sound, as a plugin with a fault does (engine/tests/test_plugin)
function copyPlugin(from: string, into: string, name: string): void {
  const copy = join(into, `${name}.vst3`);
  cpSync(join(from, 'GK Test Gain.vst3'), copy, { recursive: true });
  if (name === 'GK Test Gain') return;
  rmSync(join(copy, 'Contents', 'Resources', 'moduleinfo.json'), { force: true });
  if (process.platform !== 'darwin') {
    for (const entry of readdirSync(join(copy, 'Contents'), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && entry.name.startsWith('GK Test Gain.')) renameSync(join(entry.parentPath, entry.name), join(entry.parentPath, entry.name.replace('GK Test Gain', name)));
    }
  }
}

describe.skipIf(!engineProgram || !testPluginFolder)('learning plugins in engines of their own', () => {
  let folder: string;
  let engine: RunningEngine;
  let keeper: EngineClient;
  let learner: PluginLearner;
  let good: string;
  let falls: string;
  const views: LearnView[] = [];
  const ended = (): Promise<LearnView> => until('the learning to end', () => Promise.resolve(learner.view), (view) => !view.running && view.items.length > 0, 120000);

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-learner-'));
    const plugins = join(folder, 'plugins');
    copyPlugin(testPluginFolder!, plugins, 'GK Test Gain');
    copyPlugin(testPluginFolder!, plugins, 'GK Falls');
    engine = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'engine') });
    keeper = await EngineClient.connect(engine.port, engine.token);
    const scan = await jobDone(keeper, user, () => keeper.command('plugin.scan', { meta: user, folders: [plugins] }));
    expect(scan.stage).toBe('done');
    const found = (await keeper.command('plugin.list', { meta: user })).plugins;
    good = found.find((plugin) => plugin.file.includes('GK Test Gain'))!.id;
    falls = found.find((plugin) => plugin.file.includes('GK Falls'))!.id;
    learner = new PluginLearner({
      program: engineProgram!,
      settings: join(folder, 'engine'),
      folder: join(folder, 'learning'),
      keeper,
      changed: (view) => views.push(view),
    });
  }, 120000);

  afterAll(async () => {
    await learner?.shutdown();
    keeper?.close();
    await engine?.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });

  test('nothing is running at first, and what is not a request to start or stop is not acted on', async () => {
    expect(learner.view).toEqual({ running: false, items: [] });
    await learner.act(null);
    await learner.act({ do: 'start' });
    await learner.act({ do: 'start', plugins: ['VST3-Nothing-1-1', 7] });
    await learner.act({ do: 'something else', plugins: [good] });
    expect(learner.view).toEqual({ running: false, items: [] });
  });

  test('a plugin is listened to and what was learned is with it afterwards, in the engine that keeps it', async () => {
    views.length = 0;
    await learner.act({ do: 'start', plugins: [good, 'VST3-Nothing-1-1'] });
    // Only what a scan has found is taken; a second start while one runs is not
    expect(learner.view).toMatchObject({ running: true, items: [{ plugin: good, name: 'GK Test Gain' }] });
    await learner.act({ do: 'start', plugins: [falls] });
    expect(learner.view.items).toHaveLength(1);

    const end = await ended();
    expect(end.items).toEqual([{ plugin: good, name: 'GK Test Gain', state: 'done', done: 6, of: 6, parameter: '', problem: null }]);
    // The window was told along the way: which parameter, and how far
    const said = views.filter((view) => view.items[0]?.state === 'listening' && view.items[0].parameter !== '').map((view) => `${view.items[0]!.done}/${view.items[0]!.of} ${view.items[0]!.parameter}`);
    expect(said).toEqual(['0/6 Gain', '1/6 Drive', '2/6 Cutoff', '3/6 Width', '4/6 Mode', '5/6 Invert']);
    expect(views.at(-1)).toEqual(end);

    const { profile } = await keeper.command('plugin.getProfile', { meta: user, plugin: good });
    expect(profile.learned).toMatchObject({ method: 'listening-1', stale: false, heard: ['level'] });
    expect(profile.learned!.parameters.map((parameter) => parameter.does.split(':')[0])).toEqual(['Level', 'Level', nothing, nothing, nothing, nothing]);
    // Nothing of it is left on the disk, and the engine that keeps it had no project opened by this
    expect(existsSync(join(folder, 'learning'))).toBe(false);
    await expect(keeper.command('project.getState', { meta: user })).rejects.toThrow('No project is open.');
  }, 180000);

  test('a plugin that takes its engine down fails by itself: the next one is still listened to, and the keeping engine never notices', async () => {
    await keeper.command('plugin.setProfile', { meta: user, plugin: good, learned: null });
    await learner.act({ do: 'start', plugins: [falls, good] });
    const end = await ended();
    const byPlugin = new Map(end.items.map((item) => [item.plugin, item]));
    expect(byPlugin.get(falls)).toMatchObject({ state: 'failed', problem: 'The plugin stopped working while it was listened to. Nothing was learned about it.' });
    expect(byPlugin.get(good)).toMatchObject({ state: 'done', problem: null });
    expect((await keeper.command('plugin.getProfile', { meta: user, plugin: falls })).profile.learned).toBeUndefined();
    expect((await keeper.command('plugin.getProfile', { meta: user, plugin: good })).profile.learned).toBeDefined();
    expect(keeper.connected).toBe(true);
  }, 240000);

  test('stopping ends it soon, and what was not finished is not kept', async () => {
    await keeper.command('plugin.setProfile', { meta: user, plugin: good, learned: null });
    await learner.act({ do: 'start', plugins: [good] });
    await until('the first parameter to be listened to', () => Promise.resolve(learner.view), (view) => view.items[0]!.parameter !== '', 60000);
    const asked = Date.now();
    await learner.act({ do: 'stop' });
    expect(Date.now() - asked).toBeLessThan(10000);
    expect(learner.view).toMatchObject({ running: false, items: [{ plugin: good, state: 'stopped', problem: null }] });
    expect((await keeper.command('plugin.getProfile', { meta: user, plugin: good })).profile.learned).toBeUndefined();
    expect(existsSync(join(folder, 'learning'))).toBe(false);
  }, 120000);
});
