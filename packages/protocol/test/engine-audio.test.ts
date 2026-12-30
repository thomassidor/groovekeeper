// The sound output, with the real engine program over its WebSocket: what there is to choose from, a choice that is
// kept for the next start, and who may choose. Nothing is played here: no project has a clip, and the test tone is
// only asked of an engine that has no sound card. What this computer has for outputs is its own, so the part with a
// sound card checks what holds on any computer, also one that has none (as the machines of CI).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type AudioDevices, type Meta, type RunningEngine } from '../src/index.ts';
import { engineProgram } from './find-engine.ts';

const user: Meta = { source: 'user' };
const agent: Meta = { source: 'agent', runId: 'run_0123456789ab', reason: 'Another output.' };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const refused = async (asked: Promise<unknown>): Promise<EngineError> => {
  const error = await asked.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(EngineError);
  return error as EngineError;
};

describe.skipIf(!engineProgram)('the sound output, over the WebSocket', () => {
  let scratch: string;
  let engine: RunningEngine | undefined;
  let client: EngineClient | undefined;

  const start = async (device: 'system' | 'clock', settings?: string): Promise<EngineClient> => {
    client?.close();
    await engine?.stop();
    engine = await startEngine({ program: engineProgram!, device, ...(settings ? { settings } : {}) });
    client = await EngineClient.connect(engine.port, engine.token);
    return client;
  };

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-audio-'));
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('an engine on a clock has nothing to choose, and says so', async () => {
    const link = await start('clock', join(scratch, 'clock'));
    const { audio } = await link.command('audio.getDevices', { meta: user });
    expect(audio).toEqual({ current: null, types: [], fixed: true, problem: 'This engine plays on a clock, not on a sound card. There is nothing to choose.' });
    // An agent may read it too
    expect((await link.command('audio.getDevices', { meta: agent })).audio).toEqual(audio);

    const set = await refused(link.command('audio.setDevice', { meta: user, sampleRate: 48000 }));
    expect(set.reason).toBe('UNSUPPORTED');
    const tone = await refused(link.command('audio.testTone', { meta: user }));
    expect(tone.reason).toBe('UNSUPPORTED');
    expect(existsSync(join(scratch, 'clock', 'audio.json'))).toBe(false);
  });

  test('the sound output and a tone on it are the user\u2019s, not an agent\u2019s', async () => {
    const link = client!;
    for (const asked of [link.command('audio.setDevice', { meta: agent, bufferSize: 512 }), link.command('audio.testTone', { meta: agent })]) {
      const error = await refused(asked);
      expect(error.reason).toBe('UNSUPPORTED');
      expect(error.data).toMatchObject({ at: '/meta/source' });
    }
  });

  test('what does not fit the schema is refused before anything is opened', async () => {
    const link = client!;
    for (const params of [{ meta: user, sampleRate: 10 }, { meta: user, bufferSize: 3 }, { meta: user, bufferSize: 256.5 }, { meta: user, output: '' }, { meta: user, input: 'Microphone' }]) {
      expect((await refused(link.command('audio.setDevice', params as never))).reason).toBe('INVALID');
    }
  });

  test('with a sound card: what there is, a choice that is kept for the next start, and names that are none', async () => {
    const settings = join(scratch, 'system');
    let link = await start('system', settings);
    const { audio } = await link.command('audio.getDevices', { meta: user });
    expect(audio.fixed).toBe(false);
    expect(Array.isArray(audio.types)).toBe(true);
    for (const type of audio.types) expect(typeof type.name).toBe('string');

    const noType = await refused(link.command('audio.setDevice', { meta: user, type: 'GK made-up driver' }));
    expect(noType.reason).toBe('NOT_FOUND');
    expect(noType.data).toMatchObject({ at: '/type' });

    const now = audio.current;
    if (!now) {
      // A computer without a sound output: that is said, and the engine runs all the same
      expect(typeof audio.problem).toBe('string');
      expect(existsSync(join(settings, 'audio.json'))).toBe(false);
      return;
    }
    expect(audio.types.find((type) => type.name === now.type)?.outputs).toContain(now.output);
    expect(now.sampleRates).toContain(now.sampleRate);
    expect(now.bufferSize).toBeGreaterThan(0);

    const noOutput = await refused(link.command('audio.setDevice', { meta: user, output: 'GK made-up output' }));
    expect(noOutput.reason).toBe('NOT_FOUND');
    expect(noOutput.data).toMatchObject({ at: '/output' });
    // Nothing was written down for what was refused
    expect(existsSync(join(settings, 'audio.json'))).toBe(false);

    // The same output again, at another buffer if it has one: it is open, and the choice is written down
    const buffer = now.bufferSizes.find((size) => size !== now.bufferSize && size >= 256) ?? now.bufferSize;
    const chosen = (await link.command('audio.setDevice', { meta: user, type: now.type, output: now.output, bufferSize: buffer })).audio;
    expect(chosen.current).toMatchObject({ type: now.type, output: now.output });
    const kept = JSON.parse(readFileSync(join(settings, 'audio.json'), 'utf8')) as { type: string; output: string; bufferSize: number };
    expect(kept).toMatchObject({ type: now.type, output: now.output, bufferSize: chosen.current!.bufferSize });

    // A project plays on it: the playhead moves. Nothing is heard: its one clip is two seconds of silence.
    // (An empty project is not played at all.)
    await link.command('project.create', { meta: user, folder: join(scratch, 'Song'), name: 'Song' });
    const frames = 2 * 48000;
    const silence = Buffer.alloc(44 + frames * 2);
    silence.write('RIFF', 0);
    silence.writeUInt32LE(36 + frames * 2, 4);
    silence.write('WAVEfmt ', 8);
    silence.writeUInt32LE(16, 16);
    silence.writeUInt16LE(1, 20); // PCM
    silence.writeUInt16LE(1, 22); // one channel
    silence.writeUInt32LE(48000, 24);
    silence.writeUInt32LE(48000 * 2, 28);
    silence.writeUInt16LE(2, 32);
    silence.writeUInt16LE(16, 34);
    silence.write('data', 36);
    silence.writeUInt32LE(frames * 2, 40);
    writeFileSync(join(scratch, 'silence.wav'), silence);
    const { asset } = await link.command('asset.import', { meta: user, path: join(scratch, 'silence.wav') });
    const { track } = await link.command('track.create', { meta: user, kind: 'audio', name: 'Silence' });
    await link.command('clip.add', { meta: user, trackId: track.id, assetId: asset.id, at: { bar: 1 } });
    await link.command('transport.play', { meta: user });
    await sleep(600);
    const playing = await link.command('transport.get', { meta: user });
    await link.command('transport.stop', { meta: user });
    expect(playing.playing).toBe(true);
    expect(playing.seconds).toBeGreaterThan(0.1);

    // The next start opens what was chosen
    link = await start('system', settings);
    const again: AudioDevices = (await link.command('audio.getDevices', { meta: user })).audio;
    expect(again.current).toMatchObject({ type: now.type, output: now.output, bufferSize: chosen.current!.bufferSize });

    // A file that names an output this computer does not have is no reason not to start: the default opens, and
    // the file is left as it was
    const gone = JSON.stringify({ type: now.type, output: 'GK made-up output', sampleRate: 48000, bufferSize: 512 });
    writeFileSync(join(settings, 'audio.json'), gone);
    link = await start('system', settings);
    expect((await link.command('audio.getDevices', { meta: user })).audio.current).not.toBeNull();
    expect(readFileSync(join(settings, 'audio.json'), 'utf8')).toBe(gone);
    writeFileSync(join(settings, 'audio.json'), 'made up: not JSON');
    link = await start('system', settings);
    expect((await link.command('audio.getDevices', { meta: user })).audio.current).not.toBeNull();
  }, 120000);
});
