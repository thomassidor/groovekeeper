// Learning a plugin by listening: the test sound goes through an effect while one of its parameters is moved, and
// what is heard is put into words. The bundled effects stand in for plugins whose behaviour is known, since they go
// through the same listening; then the test plugin is learned as a third-party plugin is, from its scan to the text.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram, testPluginFolder } from '../../protocol/test/find-engine.ts';
import { describe as describePlaces, hear, jobDone, learnPlugin, makeBench, newRunId, pluginText, quietBelowLoudDb, Session, sweep, toKeep, type Bench, type Heard, type Heardness, type Place } from '../src/index.ts';
import { call, user } from './song.ts';

describe.skipIf(!engineProgram)('learning an effect by listening', () => {
  let folder: string;
  let engine: RunningEngine;
  let client: EngineClient;
  let bench: Bench;
  let dry: Heard;

  /** A bundled effect with `base` set, one of its parameters moved through `values`: what was heard, against `base`. */
  const moved = async (type: string, base: Record<string, number | boolean>, id: string, values: number[]): Promise<{ heard: Heardness[]; does: string; places: Place[] }> => {
    const { plugin } = await client.command('plugin.insert', { meta: user, trackId: bench.trackId, type: type as 'eq', parameters: base });
    const reference = await hear(client, bench);
    const places = await sweep(client, bench, plugin.id, reference, values.map((value) => ({ text: String(value), parameters: { [id]: value } })));
    await client.command('plugin.remove', { meta: user, pluginId: plugin.id });
    return { ...describePlaces(reference, places), places };
  };

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-learn-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'engine') });
    client = await EngineClient.connect(engine.port, engine.token);
    bench = await makeBench(client, join(folder, 'bench'));
    dry = await hear(client, bench);
  }, 120000);

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('the test sound is what it is meant to be: two noises 24 dB apart, a pure tone, a hit, then silence', () => {
    expect(dry.loudDb - dry.quietDb).toBeCloseTo(quietBelowLoudDb, 0);
    expect(dry.besideToneDb).toBeLessThan(-50);
    expect(dry.afterDb).toBeLessThan(-150);
    expect(dry.hitDb).toBeGreaterThan(-84);
    expect(dry.correlation!).toBeGreaterThan(0.5);
    // (Of the whole sound, the tone with it, which is the same on both sides)
    expect(dry.correlation!).toBeLessThan(0.95);
    // Noise with something in every band
    expect(Math.max(...dry.loudBands) - Math.min(...dry.loudBands)).toBeLessThan(12);
  });

  test('a gain is heard as level and nothing else, to the tenth of a dB', async () => {
    const gain = await moved('eq', {}, 'outputGainDb', [-6, 0, 6]);
    expect(gain.heard).toEqual(['level']);
    expect(gain.places.map((place) => place.levelDb)).toEqual([-6, 0, 6]);
    expect(gain.does).toBe('Level: \u22126.0 dB at "-6", 0.0 dB at "0", +6.0 dB at "6".');
  });

  test('a bell of an EQ is heard as tone, at its place in the spectrum and with its sign', async () => {
    const bell = await moved('eq', { 'band4.on': true, 'band4.frequencyHz': 3150 }, 'band4.gainDb', [-9, 0, 9]);
    expect(bell.heard).toContain('tone');
    expect(bell.heard).not.toContain('dynamics');
    expect(bell.heard).not.toContain('tail');
    const [cut, flat, boost] = bell.places;
    expect(flat!.tone).toBeNull();
    expect(cut!.tone!.hz).toBe(3150);
    expect(cut!.tone!.db).toBeLessThan(-6);
    expect(boost!.tone!.hz).toBe(3150);
    expect(boost!.tone!.db).toBeGreaterThan(6);
    expect(bell.does).toContain('around 3.2 kHz');

    // A frequency is heard as tone too: the place of the change moves with it
    const place = await moved('eq', { 'band4.on': true, 'band4.gainDb': 9 }, 'band4.frequencyHz', [200, 8000]);
    expect(place.heard).toContain('tone');
    // (Against a bell at 1 kHz: where it now is, it is louder than before)
    expect(place.places[0]!.tone!.hz).toBeLessThan(700);
    expect(place.places[1]!.tone!.hz).toBeGreaterThan(2000);
  });

  test('a compressor holds loud sound back more than quiet sound, and a gate does the opposite', async () => {
    const threshold = await moved('compressor', { thresholdDb: 0 }, 'thresholdDb', [0, -20, -40]);
    expect(threshold.heard).toContain('dynamics');
    expect(threshold.places[0]!.loudOverQuietDb).toBe(0);
    expect(threshold.places[2]!.loudOverQuietDb).toBeLessThan(-3);
    expect(threshold.does).toContain('Holds loud sound back more than quiet sound');

    const gate = await moved('gate', { thresholdDb: -80 }, 'thresholdDb', [-80, -20]);
    expect(gate.heard).toContain('dynamics');
    expect(gate.places[1]!.loudOverQuietDb).toBeGreaterThan(10);
    expect(gate.does).toContain('Turns quiet sound down more than loud sound');
  });

  test('saturation adds overtones to a pure tone, a reverb makes the sound go on, a width changes how alike the sides are', async () => {
    const drive = await moved('saturation', { driveDb: 0 }, 'driveDb', [0, 18, 36]);
    expect(drive.heard).toContain('overtones');
    expect(drive.places[2]!.besideToneDb).toBeGreaterThan(drive.places[0]!.besideToneDb + 20);

    const room = await moved('reverb', { mixPercent: 0 }, 'mixPercent', [0, 50, 100]);
    expect(room.heard).toContain('tail');
    expect(room.places[0]!.tailBelowHitDb).toBeNull();
    expect(room.places[2]!.tailBelowHitDb).not.toBeNull();
    // And the other way: with the room there, the parameter that takes it away is a tail parameter too
    const gone = await moved('reverb', { mixPercent: 50 }, 'mixPercent', [0]);
    expect(gone.heard).toContain('tail');

    const width = await moved('stereoWidth', {}, 'widthPercent', [0, 100, 200]);
    expect(width.heard).toContain('width');
    expect(width.places[0]!.correlation).toBe(1);
    expect(width.places[2]!.correlation!).toBeLessThan(width.places[1]!.correlation!);
  });
});

describe.skipIf(!engineProgram || !testPluginFolder)('learning a third-party plugin by listening', () => {
  let folder: string;
  let engine: RunningEngine;
  let client: EngineClient;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-learn-vst-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'engine') });
    client = await EngineClient.connect(engine.port, engine.token);
  }, 120000);

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('the test plugin: what its heard parameters do is found in dB, and the ones that are only kept are said to show nothing', async () => {
    const scan = await jobDone(client, user, () => client.command('plugin.scan', { meta: user, folders: [testPluginFolder!] }));
    expect(scan.stage).toBe('done');
    const { plugins } = await client.command('plugin.list', { meta: user });
    const found = plugins.find((plugin) => plugin.name === 'GK Test Gain')!;

    const seen: string[] = [];
    const learned = await learnPlugin(client, { plugin: found.id, folder: join(folder, 'bench'), all: true, onProgress: (_done, _of, name) => seen.push(name) });
    expect(learned).toMatchObject({ name: 'GK Test Gain', method: 'listening-1', left: 0 });
    // The plugin halves the signal at its defaults
    expect(learned.atDefaults).toBe('Level: \u22126.0 dB at "its defaults".');

    const by = (name: string) => learned.parameters.find((parameter) => parameter.name === name)!;
    expect(by('Drive').heard).toEqual(['level']);
    // Five places of the eleven a scan reads, each louder by what its own text says
    expect(by('Drive').places.map((place) => [place.text, place.levelDb])).toEqual([['0.0 dB', 0], ['7.2 dB', 7.2], ['12.0 dB', 12], ['19.2 dB', 19.2], ['24.0 dB', 24]]);
    expect(by('Gain').heard).toEqual(['level']);
    // At its lowest nothing comes out, and that is all that is said of that place
    expect(by('Gain').places[0]).toMatchObject({ silent: true, tone: null });
    expect(by('Gain').does).toMatch(/^Level: silence at "[^"]+", /);
    // Its top is twice its default: 6 dB up
    expect(by('Gain').places.at(-1)!.levelDb).toBe(6);
    for (const kept of ['Cutoff', 'Width', 'Mode', 'Invert']) {
      expect(by(kept).heard).toEqual([]);
      expect(by(kept).does).toBe('Nothing was heard to change with the other parameters at their defaults. It may need another one switched on.');
    }
    expect(seen.slice(0, -1)).toEqual(learned.parameters.map((parameter) => parameter.name));
    expect(learned.heard).toEqual(['level']);

    // Kept with the plugin by the engine, and there when the profile is asked for
    const { profile } = await client.command('plugin.setProfile', { meta: user, plugin: found.id, learned: toKeep(learned) });
    expect(profile.learned).toMatchObject({ method: 'listening-1', stale: false, heard: ['level'], left: 0 });
    // Its own six and the bypass every VST3 has, which was listened to as well because all were asked for
    expect(profile.learned!.parameters.map((parameter) => parameter.id)).toEqual(learned.parameters.map((parameter) => parameter.id));
    expect(learned.parameters.map((parameter) => parameter.name).sort()).toEqual(['Bypass', 'Cutoff', 'Drive', 'Gain', 'Invert', 'Mode', 'Width']);

    // What a model is told of it: the parameters that matter, from where to where, and what each was heard to do
    const text = pluginText(profile);
    expect(text).toContain('found: Level: \u22126.0 dB at "its defaults".');
    expect(text).toContain('"Drive": from "0.0 dB" to "24.0 dB". Heard: Level: 0.0 dB at "0.0 dB", +7.2 dB at "7.2 dB"');
    expect(text).not.toContain('not listened to');

    // The AI's own tool says it: in the list of what it may use once the user has said so, of the plugin before it
    // is on a track, and of the device that is
    const session = new Session({ engine: client, stage: 'mix', runId: newRunId() });
    const asText = async (input: Record<string, string>): Promise<string> => (await call(session, 'get_effect', input)).text;
    expect(await asText({})).not.toContain('GK Test Gain');
    expect(await asText({ plugin: found.id })).toContain('There is no plugin');
    await client.command('plugin.setProfile', { meta: user, plugin: found.id, aiMayUse: true });
    expect(await asText({})).toContain(`"GK Test Gain" by ${found.maker} (${found.id}), heard to change: level`);
    const before = await asText({ plugin: found.id });
    expect(before).toContain('plugin.insert with type "vst3"');
    expect(before).toContain('"Drive": from "0.0 dB" to "24.0 dB". Heard: Level: 0.0 dB at "0.0 dB"');
    const device = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.flatMap((track) => track.plugins)[0]!;
    const on = await asText({ plugin_id: device.id });
    // Every parameter went back to its default between the turns of listening: the drive stands at nothing
    expect(on).toContain('"Drive": from "0.0 dB" to "24.0 dB", now "0.0 dB". Heard: Level:');

    // Forgotten again with null
    expect((await client.command('plugin.setProfile', { meta: user, plugin: found.id, learned: null })).profile.learned).toBeUndefined();
    expect(await asText({ plugin: found.id })).toContain('It has not been listened to');
  }, 180000);
});
