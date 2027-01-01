// A VST3 plugin in the real engine, over its WebSocket: found by a scan, put on the track, heard in the meter,
// its window opened. The plugin is "GK Test Gain", built from engine/tests/test_plugin: it halves the signal.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Meter, type RunningEngine } from '../src/index.ts';
import { engineProgram, testPluginFolder } from './find-engine.ts';
import { writeTone } from './tone.ts';

interface Scan {
  found: Array<{ id: string; name: string; maker: string; format: string; file: string }>;
  failed: Array<{ file: string; reason: string }>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!engineProgram || !testPluginFolder)('a plugin in the engine', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let folder: string;
  let tone: string;
  let pluginId: string;
  let latest: Meter | undefined;

  /** Waits until the left channel's peak is where it should be. The tone's own peak is -6.02 dBFS. */
  const leftPeak = async (wanted: number): Promise<number> => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      if (latest && Math.abs(latest.peakDb[0] - wanted) < 0.3) break;
      await sleep(25);
    }
    return latest?.peakDb[0] ?? Number.NaN;
  };

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-plugins-'));
    tone = join(folder, 'tone.wav');
    writeTone(tone, 60);
    // The old scan of one folder is a test door now
    engine = await startEngine({ program: engineProgram!, device: 'clock', env: { GK_TEST_DOOR: '1' } });
    client = await EngineClient.connect(engine.port, engine.token);
    client.onMeter((meter) => {
      latest = meter;
    });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(folder, { recursive: true, force: true });
  });

  test('a scan finds the plugin and says what it is', async () => {
    const scan = await client.call<Scan>('plugins.scan', { path: testPluginFolder });
    expect(scan.failed).toEqual([]);
    expect(scan.found).toHaveLength(1);
    expect(scan.found[0]).toMatchObject({ name: 'GK Test Gain', maker: 'Groovekeeper', format: 'VST3' });
    pluginId = scan.found[0]!.id;
  });

  test('wrong arguments and a missing folder are told apart', async () => {
    await expect(client.call('plugins.scan', {})).rejects.toMatchObject({ code: -32602 });
    await expect(client.call('plugins.scan', { path: testPluginFolder, timeoutSeconds: 'long' })).rejects.toMatchObject({ code: -32602 });
    await expect(client.call('plugins.scan', { path: join(folder, 'nothing-here') })).rejects.toMatchObject({ code: -32000 });
    await expect(client.call('probe.plugin.insert', {})).rejects.toMatchObject({ code: -32602 });
    await expect(client.call('probe.plugin.window', { show: 'yes' })).rejects.toMatchObject({ code: -32602 });
  });

  test('a plugin needs a loaded file and a scan that found it', async () => {
    await expect(client.call('probe.plugin.insert', { id: pluginId })).rejects.toThrow('Nothing is loaded.');
    await client.call('probe.load', { path: tone });
    await expect(client.call('probe.plugin.insert', { id: 'VST3-nothing-0-0' })).rejects.toThrow('Scan its folder first');
    await expect(client.call('probe.plugin.window', { show: true })).rejects.toThrow('No plugin is on the track.');
  });

  test('the plugin halves what plays, and taking it off brings the level back', async () => {
    await client.call('probe.play');
    expect(await leftPeak(-6.02)).toBeCloseTo(-6.02, 0);

    const inserted = await client.call<{ name: string; parameters: number }>('probe.plugin.insert', { id: pluginId });
    expect(inserted.name).toBe('GK Test Gain');
    expect(inserted.parameters).toBeGreaterThanOrEqual(1);
    expect(await leftPeak(-12.04)).toBeCloseTo(-12.04, 0);

    await client.call('probe.plugin.remove');
    expect(await leftPeak(-6.02)).toBeCloseTo(-6.02, 0);
    expect((await client.call<{ playing: boolean }>('probe.position')).playing).toBe(true);
  });

  test("the plugin's own window opens and closes while the engine plays", async () => {
    await client.call('probe.plugin.insert', { id: pluginId });
    const opened = await client.call<{ showing: boolean; width: number; height: number; title: string }>('probe.plugin.window', { show: true });
    expect(opened.showing).toBe(true);
    expect(opened.title).toBe('GK Test Gain');
    expect(opened.width).toBeGreaterThan(50);
    expect(opened.height).toBeGreaterThan(20);
    expect(await leftPeak(-12.04)).toBeCloseTo(-12.04, 0);

    const closed = await client.call<{ showing: boolean }>('probe.plugin.window', { show: false });
    expect(closed.showing).toBe(false);
    await client.call('probe.stop');
  });

  test('a plugin that dies while it plays takes the engine with it, and the app is told', async () => {
    const doomed = await startEngine({ program: engineProgram!, device: 'clock', env: { GK_TEST_PLUGIN: 'die-on-process', GK_TEST_DOOR: '1' } });
    const link = await EngineClient.connect(doomed.port, doomed.token);
    const closed = new Promise<void>((resolve) => link.onClose(resolve));
    try {
      const scan = await link.call<Scan>('plugins.scan', { path: testPluginFolder });
      await link.call('probe.load', { path: tone });
      await link.call('probe.plugin.insert', { id: scan.found[0]!.id });
      // The answer to "play" may or may not arrive before the engine is gone. If it doesn't, the call fails with
      // "the engine went away" instead of hanging.
      await link.call('probe.play').catch((error: unknown) => expect(String(error)).toMatch(/went away|did not start playing/));
      // The plugin writes where nothing is: the engine ends as after any crash, with the system's code for it, or
      // on a signal, which leaves no code at all. Never with 0, and not by the plugin asking to end (71).
      const code = await doomed.exited;
      expect(code).not.toBe(0);
      expect(code).not.toBe(71);
      await closed;
      expect(link.connected).toBe(false);
    } finally {
      link.close();
      await doomed.stop();
    }
  });
});
