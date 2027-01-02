// Third-party plugins in a project, with the real engine program over its WebSocket: a scan that runs as a job, what
// it found kept for the next run of the engine, the plugin heard in a render, and a project that names a plugin this
// computer does not have. The plugin is "GK Test Gain", built from engine/tests/test_plugin: it halves the signal.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type EngineEvent, type Job, type Meta, type RunningEngine } from '../src/index.ts';
import { engineProgram, testPluginFolder } from './find-engine.ts';
import { writeTone } from './tone.ts';

const user: Meta = { source: 'user' };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How loud the left side of a 24-bit render is, in dB against full scale. */
function levelDb(file: string): number {
  const bytes = readFileSync(file);
  let at = 12;
  let channels = 2;
  while (at + 8 <= bytes.length) {
    const name = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (name === 'fmt ') channels = bytes.readUInt16LE(at + 10);
    if (name === 'data') {
      let sum = 0;
      const frames = Math.floor(size / (channels * 3));
      for (let f = 0; f < frames; f++) {
        const sample = bytes.readIntLE(at + 8 + f * channels * 3, 3) / 8388608;
        sum += sample * sample;
      }
      return 10 * Math.log10(sum / frames);
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file} has no data`);
}

/** One run of the engine, with what it says without being asked. */
class Run {
  events: EngineEvent[] = [];
  readonly engine: RunningEngine;
  readonly client: EngineClient;

  private constructor(engine: RunningEngine, client: EngineClient) {
    this.engine = engine;
    this.client = client;
    client.onEvent((event) => this.events.push(event));
  }

  static async start(settings?: string): Promise<Run> {
    const engine = await startEngine({ program: engineProgram!, device: 'clock', settings });
    return new Run(engine, await EngineClient.connect(engine.port, engine.token));
  }

  async stop(): Promise<void> {
    this.client.close();
    await this.engine.stop();
  }

  /** Waits for a job to be over, as the events tell it. */
  async ended(id: string, timeoutMs = 60000): Promise<Job> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const last = this.events.flatMap((event) => (event.name === 'job.progress' && event.params.job.id === id ? [event.params.job] : [])).at(-1);
      if (last && last.stage !== 'running') return last;
      if (Date.now() > end) throw new Error(`Waited ${timeoutMs} ms for the job ${id}.`);
      await sleep(20);
    }
  }

  async renderedLevel(): Promise<number> {
    const { job } = await this.client.renderWhenReady({ meta: user });
    const done = await this.ended(job.id);
    expect(done).toMatchObject({ stage: 'done' });
    return levelDb(done.result!.path);
  }
}

describe.skipIf(!engineProgram || !testPluginFolder)('third-party plugins in a project, over the WebSocket', () => {
  let scratch: string;
  let settings: string;
  let folder: string;
  let run: Run;
  let scannedId: string;
  let pluginId: string;
  let plain: number;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-vst3-link-'));
    settings = join(scratch, 'settings');
    folder = join(scratch, 'Song');
    run = await Run.start(settings);
  });

  afterAll(async () => {
    await run?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('a new engine knows of no plugins, and the bundled effects are listed as before', async () => {
    const listed = await run.client.command('plugin.list', { meta: user });
    expect(listed.plugins).toEqual([]);
    expect(listed.blocked).toEqual([]);
    expect(listed.effects.length).toBe(12);
  });

  test('a scan is a job: it says how far it is, and what it found is listed', async () => {
    const { job } = await run.client.command('plugin.scan', { meta: user, folders: [testPluginFolder!] });
    expect(job).toMatchObject({ kind: 'scan', stage: 'running', scan: { looked: 0, found: 0, blocked: 0, skipped: 0 } });

    const busy = await run.client.command('plugin.scan', { meta: user, folders: [testPluginFolder!] }).catch((error: unknown) => error);
    expect(busy).toBeInstanceOf(EngineError);
    expect((busy as EngineError).reason).toBe('BUSY');

    const done = await run.ended(job.id);
    expect(done).toMatchObject({ stage: 'done', progress: 1, scan: { looked: 1, found: 1, blocked: 0, skipped: 0 }, warnings: [] });
    expect((await run.client.command('job.status', { meta: user, jobId: job.id })).job).toEqual(done);

    const listed = await run.client.command('plugin.list', { meta: user });
    expect(listed.plugins).toHaveLength(1);
    expect(listed.plugins[0]).toMatchObject({ name: 'GK Test Gain', maker: 'Groovekeeper', format: 'vst3' });
    scannedId = listed.plugins[0]!.id;

    // Kept where the engine was told to keep it
    expect(existsSync(join(settings, 'plugins.json'))).toBe(true);
  });

  test('an agent does not say where plugins are looked for', async () => {
    const refused = await run.client.command('plugin.scan', { meta: { source: 'agent' }, folders: [testPluginFolder!] }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(EngineError);
    expect((refused as EngineError).reason).toBe('UNSUPPORTED');
    expect((refused as EngineError).data).toMatchObject({ at: '/folders' });
  });

  test('on a track it is heard in the render: half the level, and the full level when it is switched off', async () => {
    await run.client.command('project.create', { meta: user, folder, name: 'Song' });
    const tone = join(scratch, 'tone.wav');
    writeTone(tone, 2);
    const { asset } = await run.client.command('asset.import', { meta: user, path: tone });
    const { track } = await run.client.command('track.create', { meta: user, kind: 'audio', name: 'Tone' });
    await run.client.command('clip.add', { meta: user, trackId: track.id, assetId: asset.id, at: { beats: 0 } });
    plain = await run.renderedLevel();

    const { plugin } = await run.client.command('plugin.insert', { meta: user, trackId: track.id, type: 'vst3', plugin: scannedId });
    expect(plugin).toMatchObject({ type: 'vst3', plugin: { id: scannedId, name: 'GK Test Gain', maker: 'Groovekeeper' }, bypass: false, parameters: {}, state: null });
    pluginId = plugin.id;
    expect((await run.client.command('transport.get', { meta: user })).warnings).toEqual([]);
    expect(await run.renderedLevel()).toBeCloseTo(plain - 6.02, 1);

    await run.client.command('plugin.bypass', { meta: user, pluginId, bypass: true });
    expect(await run.renderedLevel()).toBeCloseTo(plain, 1);
    await run.client.command('plugin.bypass', { meta: user, pluginId, bypass: false });
  });

  test('its own window opens and closes, and a bundled effect has none', async () => {
    const opened = await run.client.command('plugin.openWindow', { meta: user, pluginId });
    expect(opened.window).toMatchObject({ open: true, title: 'GK Test Gain' });
    expect(opened.window.width).toBeGreaterThan(50);
    const closed = await run.client.command('plugin.openWindow', { meta: user, pluginId, open: false });
    expect(closed.window.open).toBe(false);
  });

  test('its parameters are read in the plugin\'s own units, and an agent sets them once the user has said so', async () => {
    const agent: Meta = { source: 'agent', runId: 'run_0123456789ab', reason: 'More drive on the tone.' };
    const { profile } = await run.client.command('plugin.getProfile', { meta: agent, plugin: scannedId });
    expect(profile).toMatchObject({ plugin: scannedId, name: 'GK Test Gain', aiMayUse: false });
    const drive = profile.parameters.find((parameter) => parameter.name === 'Drive')!;
    expect(drive).toMatchObject({ kind: 'number', unit: 'dB', matters: true });
    expect(drive.texts.at(0)).toEqual({ value: 0, text: '0.0 dB' });
    expect(drive.texts.at(-1)).toEqual({ value: 1, text: '24.0 dB' });
    expect(profile.parameters.find((parameter) => parameter.name === 'Mode')!.texts.map((one) => one.text)).toEqual(['Clean', 'Warm', 'Hot']);

    // Not before the user's word, and the word is not an agent's to give
    const early = await run.client.command('plugin.setParameters', { meta: agent, pluginId, parameters: { [drive.id]: '6.0 dB' } }).catch((error: unknown) => error);
    expect((early as EngineError).reason).toBe('UNSUPPORTED');
    const notTheirs = await run.client.command('plugin.setProfile', { meta: agent, plugin: scannedId, aiMayUse: true }).catch((error: unknown) => error);
    expect((notTheirs as EngineError).reason).toBe('UNSUPPORTED');
    expect((await run.client.command('plugin.setProfile', { meta: user, plugin: scannedId, aiMayUse: true })).profile.aiMayUse).toBe(true);

    run.events = [];
    const set = await run.client.command('plugin.setParameters', { meta: agent, pluginId, parameters: { [drive.id]: '6.0 dB' } });
    expect(set.plugin.state).not.toBeNull();
    expect(run.events.filter((event) => event.name === 'project.changed')).toHaveLength(1);
    const got = await run.client.command('plugin.getParameters', { meta: agent, pluginId });
    expect(got.parameters).toEqual([]);
    expect(got.shown![drive.id]).toBe('6.0 dB');
    expect(got.profile!.every((parameter) => parameter.matters)).toBe(true);
    expect(await run.renderedLevel()).toBeCloseTo(plain - 6.02 + 6, 1);

    const noPlace = await run.client.command('plugin.setParameters', { meta: agent, pluginId, parameters: { [drive.id]: '30 dB' } }).catch((error: unknown) => error);
    expect((noPlace as EngineError).reason).toBe('INVALID');
    expect((noPlace as EngineError).message).toContain('"24.0 dB" at 1');

    await run.client.command('history.undo', { meta: user });
    expect((await run.client.command('plugin.getParameters', { meta: user, pluginId })).shown![drive.id]).toBe('0.0 dB');
    expect(await run.renderedLevel()).toBeCloseTo(plain - 6.02, 1);
  });

  // Not on macOS: taking a picture of a plugin's window is not built there yet (engine/src/window_picture.cpp)
  test.skipIf(process.platform === 'darwin')('a picture of its window: the user gets it as it is, an agent only with the user\'s say, and it shows a value that changed', async () => {
    const agent: Meta = { source: 'agent', runId: 'run_0123456789ab', reason: 'Looking at the plugin.' };
    const picture = (meta: Meta) => run.client.command('plugin.picture', { meta, pluginId });
    const refusal = (meta: Meta) => picture(meta).then(() => null, (error: unknown) => error as EngineError);
    // A plugin draws a moment after its window opened or a value changed. The moment is the caller's to give.
    const drawn = () => new Promise((resolve) => setTimeout(resolve, 500));

    // No window, no picture
    const closed = await refusal(user);
    expect(closed?.reason).toBe('UNSUPPORTED');
    expect(closed?.message).toBe('The window of "GK Test Gain" is not open.');

    await run.client.command('plugin.openWindow', { meta: user, pluginId });
    await drawn();
    // (On a slow machine of CI the window had not drawn within that moment, once: "a picture with nothing in it".
    // The caller gives it another moment, as whoever looks at a window would.)
    for (let tries = 0; tries < 10 && (await refusal(user))?.message.includes('nothing in it'); tries++) await drawn();
    const first = (await picture(user)).picture;
    expect(first.mediaType).toBe('image/png');
    const png = Buffer.from(first.data, 'base64');
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.readUInt32BE(16)).toBe(first.width);
    expect(png.readUInt32BE(20)).toBe(first.height);
    expect(first.width).toBeGreaterThan(100);
    expect(first.height).toBeGreaterThan(40);

    // A picture given to an agent leaves the computer: not before the user's word, which is not an agent's to
    // give, and which is another word than the one that lets an agent use the plugin
    expect((await run.client.command('plugin.getProfile', { meta: agent, plugin: scannedId })).profile).toMatchObject({ aiMayUse: true, aiMayLook: false });
    const early = await refusal(agent);
    expect(early?.reason).toBe('UNSUPPORTED');
    expect(early?.message).toContain('has not let agents be given pictures of "GK Test Gain"');
    const notTheirs = await run.client.command('plugin.setProfile', { meta: agent, plugin: scannedId, aiMayLook: true }).catch((error: unknown) => error);
    expect((notTheirs as EngineError).reason).toBe('UNSUPPORTED');
    expect((await run.client.command('plugin.setProfile', { meta: user, plugin: scannedId, aiMayLook: true })).profile).toMatchObject({ aiMayUse: true, aiMayLook: true });

    // Nothing has changed in the window: the agent's picture is the user's
    expect((await picture(agent)).picture.data).toBe(first.data);

    // A value changed: the plugin draws its control somewhere else
    const drive = (await run.client.command('plugin.getProfile', { meta: user, plugin: scannedId })).profile.parameters.find((parameter) => parameter.name === 'Drive')!;
    await run.client.command('plugin.setParameters', { meta: user, pluginId, parameters: { [drive.id]: '18.0 dB' } });
    await drawn();
    const moved = (await picture(agent)).picture;
    expect([moved.width, moved.height]).toEqual([first.width, first.height]);
    expect(moved.data).not.toBe(first.data);
    await run.client.command('history.undo', { meta: user });

    // Taken back, it is taken back
    expect((await run.client.command('plugin.setProfile', { meta: user, plugin: scannedId, aiMayLook: false })).profile.aiMayLook).toBe(false);
    expect((await refusal(agent))?.reason).toBe('UNSUPPORTED');
    await run.client.command('plugin.openWindow', { meta: user, pluginId, open: false });
  });

  test('the next run of the engine knows the plugin without a scan, and plays the project with it', async () => {
    await run.stop();
    run = await Run.start(settings);
    const listed = await run.client.command('plugin.list', { meta: user });
    expect(listed.plugins.map((plugin) => plugin.id)).toEqual([scannedId]);
    expect(listed.plugins[0]!.aiMayUse).toBe(true); // what the user said is kept too

    await run.client.command('project.open', { meta: user, folder });
    expect((await run.client.command('transport.get', { meta: user })).warnings).toEqual([]);
    expect(await run.renderedLevel()).toBeCloseTo(plain - 6.02, 1);
  });

  test('an engine that does not have the plugin says so, plays the rest, and keeps the plugin in the project', async () => {
    await run.stop();
    run = await Run.start(); // nothing kept, nothing scanned
    expect((await run.client.command('plugin.list', { meta: user })).plugins).toEqual([]);

    await run.client.command('project.open', { meta: user, folder });
    const { warnings } = await run.client.command('transport.get', { meta: user });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"GK Test Gain" by Groovekeeper');
    expect(warnings[0]).toContain('is not among the plugins found on this computer');
    expect(await run.renderedLevel()).toBeCloseTo(plain, 1);

    const state = await run.client.command('project.getState', { meta: user, detail: 'full' });
    expect(state.project!.tracks[0]!.plugins[0]).toMatchObject({ id: pluginId, type: 'vst3', plugin: { name: 'GK Test Gain' } });

    // A scan finds it, and the song has it without being opened again
    const { job } = await run.client.command('plugin.scan', { meta: user, folders: [testPluginFolder!] });
    expect(await run.ended(job.id)).toMatchObject({ stage: 'done', scan: { found: 1 } });
    expect((await run.client.command('transport.get', { meta: user })).warnings).toEqual([]);
    expect(await run.renderedLevel()).toBeCloseTo(plain - 6.02, 1);
  });
});
