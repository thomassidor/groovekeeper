// Learning a plugin by listening: the test sound goes through an effect while one of its parameters is moved, and
// what is heard is put into words. The bundled effects stand in for plugins whose behaviour is known, since they go
// through the same listening; then the test plugin is learned as a third-party plugin is, from its scan to the text.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram, testPluginFolder } from '../../protocol/test/find-engine.ts';
import { describe as describePlaces, hear, heardAt, jobDone, learnPlugin, makeBench, newRunId, pluginText, quietBelowLoudDb, runStage, Session, sweep, toKeep, whereOf, type Bench, type Heard, type Heardness, type Place } from '../src/index.ts';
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
    // Of the loud noise alone, which is made to be 0.64 alike on its two sides
    expect(dry.correlation!).toBeGreaterThan(0.58);
    expect(dry.correlation!).toBeLessThan(0.7);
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
    // (Ten listenings, each a render: on a slow machine of CI they took more than the usual half minute, once)
  }, 120000);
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

    // Looking at it. A picture leaves the computer with the model, so not before the user has allowed pictures of
    // this plugin, which is another word than the one that lets the AI use it. Nothing is opened before that.
    const look = () => call(session, 'look_at_plugin', { plugin_id: device.id });
    expect(on).not.toContain('look_at_plugin');
    const early = await look();
    expect(early).toEqual({ text: 'The user has not allowed pictures of "GK Test Gain". Work from what get_effect says of it, or ask the user to allow pictures of it in Settings.', isError: true });
    const unopened = await client.command('plugin.picture', { meta: user, pluginId: device.id }).then(() => null, (error: Error) => error.message);
    expect(unopened).toBe('The window of "GK Test Gain" is not open.');
    await client.command('plugin.setProfile', { meta: user, plugin: found.id, aiMayLook: true });
    expect(await asText({ plugin_id: device.id })).toContain('look_at_plugin shows its window.');
    // (On macOS no picture of a plugin's window can be taken yet: the engine says so, and the tool hands that on)
    if (process.platform === 'darwin') {
      const refused = await look();
      expect(refused.isError).toBe(true);
      expect(refused.image).toBeUndefined();
    } else {
      const looked = await look();
      expect(looked.isError).toBe(false);
      expect(looked.text).toMatch(/^The window of "GK Test Gain" \(plg_\w+ on trk_\w+\) as it is drawn now, \d+ by \d+ pixels\. Its window is open on the user's screen\.$/);
      expect(looked.image?.mediaType).toBe('image/png');
      const png = Buffer.from(looked.image!.data, 'base64');
      expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
      // The record of the call says that there was a picture and how big, and does not keep it
      const record = session.calls.at(-1)!;
      expect(record).toMatchObject({ tool: 'look_at_plugin', isError: false, picture: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } });
      expect(JSON.stringify(record).length).toBeLessThan(600);
      // After a value changed, what it sees is another picture
      await client.command('plugin.setParameters', { meta: user, pluginId: device.id, parameters: { [by('Drive').id]: '19.2 dB' } });
      const moved = await look();
      expect(moved.image!.data).not.toBe(looked.image!.data);
      // Nothing changed: the same picture comes only after one more try, for a window that might not have drawn again yet
      const started = Date.now();
      const still = await look();
      if (still.image!.data === moved.image!.data) expect(Date.now() - started).toBeGreaterThan(1400);
      await client.command('history.undo', { meta: user });
    }
    await client.command('plugin.openWindow', { meta: user, pluginId: device.id, open: false });
    // The stages that put none of the user's plugins on a track have no such tool
    expect(new Session({ engine: client, stage: 'prepare', runId: newRunId() }).tools().map((tool) => tool.name)).not.toContain('look_at_plugin');

    // The numbers of each place that could be measured are kept too: not the lowest of the gain, where nothing came out
    const keptOf = (name: string) => profile.learned!.parameters.find((parameter) => parameter.id === by(name).id)!;
    expect(keptOf('Drive').places).toEqual([0, 7.2, 12, 19.2, 24].map((db) => ({ text: `${db.toFixed(1)} dB`, levelDb: db, toneDb: 0, dynamicsDb: 0 })));
    expect(keptOf('Gain').places.map((place) => place.text)).toEqual(by('Gain').places.slice(1).map((place) => place.text));

    // A setting is placed on the parameter's way from 0 to 1: by a text the scan read, by one between two of them,
    // by a value, and not at all where the text says nothing or is beyond what the plugin has
    const drive = profile.parameters.find((parameter) => parameter.id === by('Drive').id)!;
    expect(whereOf(drive, '12.0 dB')).toBe(0.5);
    expect(whereOf(drive, '15 dB')).toBeCloseTo(0.625, 6);
    expect(whereOf(drive, '15')).toBeCloseTo(0.625, 6);
    expect(whereOf(drive, 0.3)).toBe(0.3);
    expect([whereOf(drive, '30 dB'), whereOf(drive, '15 Hz'), whereOf(drive, 'a lot'), whereOf(drive, 1.5)]).toEqual([null, null, null, null]);
    // What it was heard to do there: at a place that was tried what was measured, between two a straight line
    expect(heardAt(drive, keptOf('Drive').places, '19.2 dB')).toEqual({ levelDb: 19.2, toneDb: 0, dynamicsDb: 0 });
    expect(heardAt(drive, keptOf('Drive').places, '15 dB')).toEqual({ levelDb: 15, toneDb: 0, dynamicsDb: 0 });
    // Beyond the places that could be measured nothing is known
    const gain = profile.parameters.find((parameter) => parameter.id === by('Gain').id)!;
    expect(heardAt(gain, keptOf('Gain').places, 0)).toBeNull();

    // A setting that was heard to change the tone or to hold loud sound back by more than a small move needs the
    // AI's reason, as with the bundled EQ and compressors. The test plugin does neither, so here what was learned of
    // it is made up: its drive as if it lifted a part of the spectrum by half its dB and held loud sound back by a
    // third of them.
    const madeUp = { ...toKeep(learned), parameters: toKeep(learned).parameters.map((parameter) => (parameter.id !== drive.id ? parameter : { ...parameter, places: parameter.places.map((place) => ({ ...place, toneDb: place.levelDb / 2, dynamicsDb: -place.levelDb / 3 })) })) };
    await client.command('plugin.setProfile', { meta: user, plugin: found.id, learned: madeUp });
    const trackOf = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((track) => track.plugins.some((plugin) => plugin.id === device.id))!;
    const driven = (text: string | number, more: Record<string, unknown> = {}) =>
      call(session, 'edit_plugins', {
        reason: 'More of the drive.',
        goal: { measure: 'band_db', of: trackOf.id, hz: 1000, direction: 'up' },
        commands: [{ command: 'plugin.setParameters', params: { pluginId: device.id, parameters: { [drive.id]: text } } }],
        ...more,
      });
    const far = await driven('19.2 dB');
    expect(far.isError).toBe(true);
    expect(far.text).toBe(
      `This goes beyond a small move: "Drive" of "GK Test Gain" on "${trackOf.name}" at "19.2 dB", which was heard to change the tone by about +9.6 dB when the plugin was listened to; "Drive" of "GK Test Gain" on "${trackOf.name}" at "19.2 dB", which was heard to hold loud sound back by about 6.4 dB when the plugin was listened to. Stay within 6 dB of EQ, 6 dB of compression and 8% of stretch, or send it again with "why_further" saying why this case needs more.`,
    );
    // Between two places that were tried: 15 dB lies between 12 and 19.2, and so does what it does
    expect((await driven('15 dB')).text).toContain('at "15 dB", which was heard to change the tone by about +7.5 dB when the plugin was listened to. Stay within');
    // As a value from 0 to 1 it is the same setting
    expect((await driven(0.8)).text).toContain('at 0.8, which was heard to change the tone by about +9.6 dB');
    // A small move goes through, and so does a big one with a reason. The plugin's own parameters are set by an
    // edit that holds nothing else, which the session sends as itself: the engine takes none in a batch.
    expect((await driven('10 dB')).text).toMatch(/^Kept\. the band around 1000 Hz of /);
    expect(await asText({ plugin_id: device.id })).toContain('"Drive": from "0.0 dB" to "24.0 dB", now "10.0 dB".');
    expect((await driven('19.2 dB', { why_further: 'The track is far too clean for this song.' })).text).toMatch(/^Kept\./);
    expect(await asText({ plugin_id: device.id })).toContain('"Drive": from "0.0 dB" to "24.0 dB", now "19.2 dB".');
    expect(session.actions.at(-1)).toMatchObject({ outcome: 'kept', whyFurther: 'The track is far too clean for this song.', commands: [{ command: 'plugin.setParameters' }] });

    // One that makes its own goal worse is taken back, and the plugin stands where it stood
    const worse = await call(session, 'edit_plugins', {
      reason: 'Less at 1 kHz.',
      goal: { measure: 'band_db', of: trackOf.id, hz: 1000, direction: 'down' },
      commands: [{ command: 'plugin.setParameters', params: { pluginId: device.id, parameters: { [drive.id]: '24.0 dB' } } }],
      why_further: 'To see what it does.',
    });
    expect(worse.text).toMatch(/^TAKEN BACK: the goal got worse\./);
    expect(await asText({ plugin_id: device.id })).toContain('now "19.2 dB".');

    // With another command beside it, it is sent back with what to do instead
    const two = await call(session, 'edit_plugins', {
      reason: 'Two at once.',
      goal: { measure: 'band_db', of: trackOf.id, hz: 1000, direction: 'up' },
      commands: [
        { command: 'plugin.setParameters', params: { pluginId: device.id, parameters: { [drive.id]: '2.4 dB' } } },
        { command: 'plugin.bypass', params: { pluginId: device.id, bypass: true } },
      ],
    });
    expect(two.isError).toBe(true);
    expect(two.text).toContain('Setting "GK Test Gain", a plugin of the user\'s, is an edit of its own');
    expect(await asText({ plugin_id: device.id })).toContain('now "19.2 dB".');

    // Put in and set by one edit: the two commands go one after the other and are judged once, with the plugin set
    // as asked. Its own starting settings are never judged: the test plugin comes 6 dB down, which by itself would
    // make this goal worse.
    const pluginsOn = async () => (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((track) => track.id === trackOf.id)!.plugins;
    const putAndSet = (text: string | number, direction: 'up' | 'down', more: Array<Record<string, unknown>> = []) =>
      call(session, 'edit_plugins', {
        reason: 'A second one, a little driven.',
        // Another goal than the edits before: a goal takes five tries and no more
        goal: { measure: 'band_db', of: trackOf.id, hz: 2000, direction },
        commands: [
          { command: 'plugin.insert', params: { trackId: trackOf.id, type: 'vst3', plugin: found.id } },
          { command: 'plugin.setParameters', params: { pluginId: 'new', parameters: { [drive.id]: text } } },
          ...more,
        ],
      });
    const editsBefore = session.actions.length;
    const both = await putAndSet('10 dB', 'up');
    expect(both.text).toMatch(/^Kept\. the band around 2000 Hz of /);
    const second = (await pluginsOn()).at(-1)!;
    expect(both.text).toContain(`New: plugin ${second.id}.`);
    expect(await pluginsOn()).toHaveLength(2);
    expect(await asText({ plugin_id: second.id })).toContain('"Drive": from "0.0 dB" to "24.0 dB", now "10.0 dB".');
    expect(session.actions).toHaveLength(editsBefore + 1);
    expect(session.actions.at(-1)).toMatchObject({ outcome: 'kept', commands: [{ command: 'plugin.insert' }, { command: 'plugin.setParameters', params: { pluginId: second.id } }] });
    // One that makes its goal worse is taken back whole: the settings and the plugin
    const bothBack = await putAndSet('2.4 dB', 'up');
    expect(bothBack.text).toMatch(/^TAKEN BACK: the goal got worse\./);
    expect((await pluginsOn()).map((plugin) => plugin.id)).toEqual([device.id, second.id]);
    expect(session.actions.at(-1)).toMatchObject({ outcome: 'reverted' });
    // Settings the plugin does not have: it is not left in the song as it came, and no edit is counted
    const notSet = await putAndSet('a lot', 'up');
    expect(notSet.isError).toBe(true);
    expect(notSet.text).toMatch(/^The plugin was put in, but could not be set: .+ It was taken out again, and the project is as it was before this edit\. No edit is counted\.$/s);
    expect((await pluginsOn()).map((plugin) => plugin.id)).toEqual([device.id, second.id]);
    expect(session.actions).toHaveLength(editsBefore + 2);
    // The session still knows where the project stands: the next edit is not taken for one on a project changed by someone else
    const after = await call(session, 'edit_plugins', {
      reason: 'A little less of the first.',
      goal: { measure: 'band_db', of: trackOf.id, hz: 500, direction: 'down' },
      commands: [{ command: 'plugin.setParameters', params: { pluginId: device.id, parameters: { [drive.id]: '18 dB' } } }],
      why_further: 'The track is far too clean for this song.',
    });
    expect(after.text).toMatch(/^Kept\./);
    expect(after.text).not.toContain('changed by someone else');
    // With a third command beside the two, it is sent back
    const three = await putAndSet('10 dB', 'up', [{ command: 'plugin.bypass', params: { pluginId: device.id, bypass: true } }]);
    expect(three.isError).toBe(true);
    expect(three.text).toContain('is put in and set by an edit that holds those two commands and nothing else');
    expect(await pluginsOn()).toHaveLength(2);
    await client.command('plugin.remove', { meta: user, pluginId: second.id });

    // Put in switched off, to look at its window before it is heard. A plugin takes settings only while sound runs
    // through it, and switched on as it comes it would be judged by settings nobody chose: so it is switched on and
    // set by one edit, judged once.
    const high = { measure: 'band_db', of: trackOf.id, hz: 4000, direction: 'up' };
    // (The user took a plugin out just now: the model looks again before it edits)
    await call(session, 'get_project');
    const off = await call(session, 'edit_plugins', { reason: 'A third one, switched off, to look at first.', goal: high, commands: [{ command: 'plugin.insert', params: { trackId: trackOf.id, type: 'vst3', plugin: found.id, bypass: true } }] });
    expect(off.text).toMatch(/^Kept/);
    const third = (await pluginsOn()).at(-1)!;
    expect(third.bypass).toBe(true);
    expect(await asText({ plugin_id: third.id })).toContain('switch it on and set it in one edit that holds plugin.bypass with "bypass": false and then plugin.setParameters for it');
    const onAndSet = (text: string) =>
      call(session, 'edit_plugins', { reason: 'Switched on, and driven.', goal: high, commands: [{ command: 'plugin.bypass', params: { pluginId: third.id, bypass: false } }, { command: 'plugin.setParameters', params: { pluginId: third.id, parameters: { [drive.id]: text } } }] });
    const editsSoFar = session.actions.length;
    const switched = await onAndSet('10 dB');
    expect(switched.text).toMatch(/^Kept\. the band around 4000 Hz of /);
    expect((await pluginsOn()).at(-1)).toMatchObject({ id: third.id, bypass: false });
    expect(await asText({ plugin_id: third.id })).toContain('now "10.0 dB".');
    expect(session.actions).toHaveLength(editsSoFar + 1);
    // Settings it does not have: it is switched off again, and no edit is counted
    await client.command('plugin.bypass', { meta: user, pluginId: third.id, bypass: true });
    await call(session, 'get_project');
    const notOn = await onAndSet('a lot');
    expect(notOn.isError).toBe(true);
    expect(notOn.text).toMatch(/^The plugin was switched on, but could not be set: .+ It was switched off again, and the project is as it was before this edit\. No edit is counted\.$/s);
    expect((await pluginsOn()).at(-1)).toMatchObject({ id: third.id, bypass: true });
    expect(session.actions).toHaveLength(editsSoFar + 1);
    await client.command('plugin.remove', { meta: user, pluginId: third.id });

    // In a run, a picture that went to the model is kept beside the run's file, and the call names it: the runs
    // folder shows all that was sent
    const runsFolder = join(folder, 'runs-looked');
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      script: ({ results }) => (results.length === 0 ? { text: 'Looking at the plugin first.', calls: [{ name: 'look_at_plugin', input: { plugin_id: device.id } }] } : null),
      runsFolder,
    });
    expect(run.file).toBeTruthy();
    const kept = JSON.parse(readFileSync(run.file!, 'utf8')) as { calls: Array<{ tool: string; isError: boolean; picture?: { width: number; height: number; file?: string } }> };
    const lookedIn = kept.calls.find((one) => one.tool === 'look_at_plugin')!;
    if (process.platform === 'darwin') expect(lookedIn.isError).toBe(true);
    else {
      expect(lookedIn.isError).toBe(false);
      expect(lookedIn.picture!.file).toBe(`${basename(run.file!, '.json')} picture 1.png`);
      const onDisk = readFileSync(join(runsFolder, lookedIn.picture!.file!));
      expect([...onDisk.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
      expect([onDisk.readUInt32BE(16), onDisk.readUInt32BE(20)]).toEqual([lookedIn.picture!.width, lookedIn.picture!.height]);
      expect(readdirSync(runsFolder).filter((name) => name.endsWith('.png'))).toHaveLength(1);
      // The run's own file holds no picture: it stays something to read
      expect(readFileSync(run.file!, 'utf8')).not.toContain(onDisk.toString('base64').slice(0, 200));
    }
    await client.command('plugin.openWindow', { meta: user, pluginId: device.id, open: false });

    // The user's own words, on the plugin and on a parameter of it. Only the user's to say. The AI is told them
    // beside what was heard, and that they count where the two differ.
    const driveOf = profile.parameters.find((parameter) => parameter.name === 'Drive')!;
    expect(await asText({ plugin: found.id })).not.toContain('The user says');
    const agent = { source: 'agent' as const, runId: 'run_0123456789ab', reason: 'Saying what the plugin is for.' };
    const notTheirs = await client.command('plugin.setProfile', { meta: agent, plugin: found.id, words: { plugin: 'Use me everywhere' } }).catch((error: Error) => error.message);
    expect(notTheirs).toContain('Only the user says');
    const worded = await client.command('plugin.setProfile', { meta: user, plugin: found.id, words: { plugin: 'A made-up gain. For the tests, "not" for songs.', parameters: { [driveOf.id]: 'Not past 12 dB' } } });
    expect(worded.profile.words).toBe('A made-up gain. For the tests, "not" for songs.');
    expect(worded.profile.parameters.find((parameter) => parameter.id === driveOf.id)!.words).toBe('Not past 12 dB');
    const told = await asText({ plugin_id: device.id });
    expect(told).toContain('The user says of it: "A made-up gain. For the tests, \\"not\\" for songs."');
    expect(told).toContain('Where it differs from what was heard, go by the user.');
    expect(told).toMatch(/"Drive": from "0\.0 dB" to "24\.0 dB", now "[^"]+"\. Heard: Level: .+ The user says: "Not past 12 dB"/);
    expect(await asText({ plugin: found.id })).toContain('The user says: "Not past 12 dB"');
    const noSuch = await client.command('plugin.setProfile', { meta: user, plugin: found.id, words: { parameters: { p999: 'No such' } } }).catch((error: Error) => error.message);
    expect(noSuch).toContain('The plugin has no parameter p999');

    // Forgotten again with null. The user's words stay: they are not what listening found.
    expect((await client.command('plugin.setProfile', { meta: user, plugin: found.id, learned: null })).profile.learned).toBeUndefined();
    expect(await asText({ plugin: found.id })).toContain('It has not been listened to');
    expect(await asText({ plugin: found.id })).toContain('The user says: "Not past 12 dB"');
    // Empty words take them away
    const bare = await client.command('plugin.setProfile', { meta: user, plugin: found.id, words: { plugin: '', parameters: { [driveOf.id]: '' } } });
    expect(bare.profile.words).toBeUndefined();
    expect(bare.profile.parameters.find((parameter) => parameter.id === driveOf.id)!.words).toBeUndefined();
    expect(await asText({ plugin: found.id })).not.toContain('The user says');
  }, 180000);
});
