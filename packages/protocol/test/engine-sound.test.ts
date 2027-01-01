// Sound from a project, with the real engine program over its WebSocket: files brought in, playback that follows the
// project, and a render that runs as a job. The engine's own tests hold the rendered samples against what they should
// be; here it is the commands, the events and the files.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type EngineEvent, type Job, type Levels, type Meta, type Meter, type RunningEngine } from '../src/index.ts';
import { engineProgram } from './find-engine.ts';
import { writeTone } from './tone.ts';

const user: Meta = { source: 'user' };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function refusal(promise: Promise<unknown>): Promise<EngineError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EngineError) return error;
    throw error;
  }
  throw new Error('The command was not refused.');
}

async function until(what: string, test: () => boolean, timeoutMs = 20000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!test()) {
    if (Date.now() > end) throw new Error(`Waited ${timeoutMs} ms for: ${what}`);
    await sleep(10);
  }
}

/** What a WAV file says about itself, and how many frames it holds. */
function wavFacts(file: string): { format: number; channels: number; sampleRate: number; bits: number; frames: number } {
  const bytes = readFileSync(file);
  expect(bytes.toString('latin1', 0, 4)).toBe('RIFF');
  let at = 12;
  let facts = { format: 0, channels: 0, sampleRate: 0, bits: 0 };
  while (at + 8 <= bytes.length) {
    const name = bytes.toString('latin1', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (name === 'fmt ') {
      facts = { format: bytes.readUInt16LE(at + 8), channels: bytes.readUInt16LE(at + 10), sampleRate: bytes.readUInt32LE(at + 12), bits: bytes.readUInt16LE(at + 22) };
    }
    if (name === 'data') return { ...facts, frames: size / (facts.channels * (facts.bits / 8)) };
    at += 8 + size + (size % 2);
  }
  throw new Error(`${file} has no data`);
}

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

describe.skipIf(!engineProgram)('sound from a project, over the WebSocket', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let other: EngineClient;
  let scratch: string;
  let folder: string;
  let trackId: string;
  let assetId: string;
  const events: EngineEvent[] = [];
  const seenByOther: EngineEvent[] = [];
  const meters: Meter[] = [];
  const levels: Levels[] = [];

  const jobEvents = (id: string): Job[] => events.flatMap((event) => (event.name === 'job.progress' && event.params.job.id === id ? [event.params.job] : []));
  const lastOf = (id: string): Job | undefined => jobEvents(id).at(-1);

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-sound-link-'));
    folder = join(scratch, 'Song');
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    other = await EngineClient.connect(engine.port, engine.token);
    client.onEvent((event) => events.push(event));
    other.onEvent((event) => seenByOther.push(event));
    client.onMeter((meter) => meters.push(meter));
    client.onLevels((one) => levels.push(one));
  });

  afterAll(async () => {
    client?.close();
    other?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('without a project there is nothing to play or render', async () => {
    expect((await refusal(client.command('transport.play', { meta: user }))).reason).toBe('NO_PROJECT');
    expect((await refusal(client.command('render.export', { meta: user }))).reason).toBe('NO_PROJECT');
    expect((await refusal(client.command('job.status', { meta: user, jobId: 'job_000000000000' }))).reason).toBe('NOT_FOUND');
  });

  test('an audio file is brought in with what the engine read in it; something else is refused', async () => {
    await client.command('project.create', { meta: user, folder, name: 'Song' });
    const tone = join(scratch, 'tone.wav');
    writeTone(tone, 3);

    const { asset } = await client.command('asset.import', { meta: user, path: tone });
    expect(asset).toMatchObject({ name: 'tone', sampleRate: 48000, channels: 2, lengthSeconds: 3 });
    expect(existsSync(join(folder, asset.file))).toBe(true);
    assetId = asset.id;

    const notes = join(scratch, 'notes.wav');
    writeFileSync(notes, 'not audio at all');
    const error = await refusal(client.command('asset.import', { meta: user, path: notes }));
    expect(error.reason).toBe('UNSUPPORTED');
    expect(error.message).toContain("can't be read as audio");
    expect(error.data.options).toEqual(['wav', 'wave', 'aif', 'aiff', 'flac', 'ogg', 'mp3']);

    const other = join(scratch, 'song.m4a');
    writeFileSync(other, 'whatever');
    const kind = await refusal(client.command('asset.import', { meta: user, path: other }));
    expect(kind.reason).toBe('UNSUPPORTED');
    expect(kind.message).toContain('WAV, AIFF, FLAC, Ogg Vorbis and MP3');
    expect(readdirSync(join(folder, 'audio'))).toHaveLength(1); // nothing of it was left in the project
  });

  test('an empty project has nothing to play or render, and says so', async () => {
    expect(await client.command('transport.get', { meta: user })).toEqual({ playing: false, seconds: 0, beats: 0, lengthSeconds: 0, loop: null, listening: { solo: [], mute: [] }, comparing: null, warnings: [] });
    expect((await refusal(client.command('transport.play', { meta: user }))).message).toContain('no clips');
    expect((await refusal(client.command('render.export', { meta: user }))).message).toContain('no clips');
  });

  test('playback follows the project: play, change while it plays, seek, stop', async () => {
    trackId = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Tone' })).track.id;
    await client.command('clip.add', { meta: user, trackId, assetId, at: { seconds: 1 } });
    expect(await client.command('transport.get', { meta: user })).toMatchObject({ playing: false, seconds: 0, lengthSeconds: 4 });

    events.length = 0;
    seenByOther.length = 0;
    meters.length = 0;
    const started = await client.command('transport.play', { meta: user, at: { bar: 1, beat: 4 } }); // 1.5 s at 120
    expect(started).toMatchObject({ playing: true, lengthSeconds: 4, warnings: [] });
    expect(started.seconds).toBeCloseTo(1.5, 1);
    expect(events.map((event) => event.name)).toEqual(['transport.changed']); // there before the answer
    await other.command('transport.get', { meta: user });
    expect(seenByOther.map((event) => event.name)).toEqual(['transport.changed']);

    await until('the tone to show on the meter', () => meters.some((meter) => meter.peakDb[0] > -6.6 && meter.peakDb[0] < -5.5));

    // With each meter come the levels of the tracks, in the project's order: the tone's track, then the master.
    // A track's level is its louder side, and of the bands of its sound the one that holds 440 Hz is the fullest.
    const ofTheTone = (one: Levels): boolean => one.peakDb.length === 2 && one.peakDb[0]! > -6.6 && one.peakDb[0]! < -5.5;
    await until('the tone to show on its track', () => levels.some(ofTheTone));
    const heard = levels.find(ofTheTone)!;
    expect(heard.peakDb[1]).toBeCloseTo(heard.peakDb[0]!, 0);
    expect(heard.bandsDb.map((bands) => bands.length)).toEqual([30, 30]);
    expect(heard.bandsDb[0]!.indexOf(Math.max(...heard.bandsDb[0]!))).toBe(12); // 400 Hz, which reaches to 447

    // A change while it plays: a level is changed on the song as it stands, and playback goes on
    await until('playback to have moved on', () => meters.some((meter) => meter.seconds > 1.7));
    meters.length = 0;
    await client.command('track.setVolume', { meta: user, trackId, volumeDb: -12 });
    await until('the quieter tone to show on the meter', () => meters.some((meter) => meter.peakDb[0] > -18.6 && meter.peakDb[0] < -17.5));
    const during = await client.command('transport.get', { meta: user });
    expect(during.playing).toBe(true);
    expect(during.seconds).toBeGreaterThan(1.7);
    expect(during.seconds).toBeLessThan(3);
    expect(during.beats).toBeCloseTo(during.seconds * 2, 6); // 120 a minute

    const jumped = await client.command('transport.seek', { meta: user, at: { seconds: 2.5 } });
    expect(jumped.playing).toBe(true);
    expect(jumped.seconds).toBeGreaterThanOrEqual(2.5);
    expect(jumped.seconds).toBeLessThan(3);

    // From near the start of the tone again, so that there is time to listen
    await client.command('transport.seek', { meta: user, at: { seconds: 1.1 } });
    levels.length = 0;
    // The tone is the same on both sides: the mix's two sides are as alike as can be
    await until('the two sides to be told alike', () => levels.some((one) => one.correlation !== null && one.correlation > 0.99));
    // Panned all the way to one side, the other is silent: there is nothing to compare, and no number
    await client.command('track.setPan', { meta: user, trackId, pan: -1 });
    levels.length = 0;
    await until('nothing to compare', () => levels.length > 3 && levels.at(-1)!.correlation === null);
    await client.command('track.setPan', { meta: user, trackId, pan: 0 });
    await until('the two sides alike again', () => levels.at(-1)!.correlation !== null && levels.at(-1)!.correlation! > 0.99);

    const stopped = await client.command('transport.stop', { meta: user });
    expect(stopped.playing).toBe(false);
    await client.command('track.setVolume', { meta: user, trackId, volumeDb: 0 });
  });

  test('playback stops at the end of the last clip and says so', async () => {
    events.length = 0;
    await client.command('transport.play', { meta: user, at: { seconds: 3.6 } });
    await until('playback to stop by itself', () => events.some((event) => event.name === 'transport.changed' && !event.params.transport.playing));
    const rest = await client.command('transport.get', { meta: user });
    expect(rest).toMatchObject({ playing: false, lengthSeconds: 4 });
    expect(rest.seconds).toBeCloseTo(4, 3);

    const error = await refusal(client.command('transport.play', { meta: user })); // from where it stands: the end
    expect(error.reason).toBe('INVALID');
    expect(error.data.range).toEqual({ from: { seconds: 0 }, to: { seconds: 4 } });
    await client.command('transport.seek', { meta: user, at: { seconds: 0 } });
  });

  test('a render is a job: it reports how far it is, and its file is whole when it says done', async () => {
    events.length = 0;
    const { job } = await client.command('render.export', { meta: user });
    expect(job).toMatchObject({ kind: 'render', stage: 'running', progress: 0, warnings: [] });
    expect(job.revision).toBe((await client.command('project.getState', { meta: user })).summary!.revision);

    await until('the render to end', () => lastOf(job.id)?.stage !== undefined && lastOf(job.id)!.stage !== 'running');
    const done = lastOf(job.id)!;
    expect(done).toMatchObject({ stage: 'done', progress: 1 });
    expect(done.result).toEqual({ path: join(folder, 'exports', 'mix 001.wav'), seconds: 4, sampleRate: 48000, channels: 2, bitDepth: 24 });
    expect(wavFacts(done.result!.path)).toEqual({ format: 1, channels: 2, sampleRate: 48000, bits: 24, frames: 4 * 48000 });
    expect((await client.command('job.status', { meta: user, jobId: job.id })).job).toEqual(done);
    expect(readdirSync(join(folder, 'exports'))).toEqual(['mix 001.wav']); // nothing half written beside it

    const progress = jobEvents(job.id).map((j) => j.progress);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
  });

  test('a stretch of the project, at another rate and depth, to a place of the sender\'s choosing', async () => {
    const path = join(scratch, 'out ÆØÅ.wav');
    const { job } = await client.command('render.export', { meta: user, path, from: { bar: 2 }, to: { seconds: 3 }, sampleRate: 44100, bitDepth: 16 });
    await until('the render to end', () => lastOf(job.id)?.stage === 'done');
    expect(lastOf(job.id)!.result).toEqual({ path, seconds: 1, sampleRate: 44100, channels: 2, bitDepth: 16 });
    expect(wavFacts(path)).toEqual({ format: 1, channels: 2, sampleRate: 44100, bits: 16, frames: 44100 });

    const float = join(scratch, 'float.wav');
    const second = await client.command('render.export', { meta: user, path: float, bitDepth: 32 });
    await until('the render to end', () => lastOf(second.job.id)?.stage === 'done');
    expect(wavFacts(float)).toMatchObject({ format: 3, bits: 32, frames: 4 * 48000 });
  });

  test('a render that cannot be is refused with the reason', async () => {
    const relative = await refusal(client.command('render.export', { meta: user, path: 'mix.wav' }));
    expect(relative).toMatchObject({ reason: 'INVALID', data: { at: '/path' } });
    const mp3 = await refusal(client.command('render.export', { meta: user, path: join(scratch, 'mix.mp3') }));
    expect(mp3).toMatchObject({ reason: 'INVALID', data: { at: '/path' } });
    const nowhere = await refusal(client.command('render.export', { meta: user, path: join(scratch, 'no such folder', 'mix.wav') }));
    expect(nowhere.reason).toBe('IO');
    const late = await refusal(client.command('render.export', { meta: user, from: { seconds: 4 } }));
    expect(late).toMatchObject({ reason: 'INVALID', data: { at: '/from', range: { from: { seconds: 0 }, to: { seconds: 4 } } } });
    const backwards = await refusal(client.command('render.export', { meta: user, from: { seconds: 2 }, to: { seconds: 1 } }));
    expect(backwards).toMatchObject({ reason: 'INVALID', data: { at: '/to' } });
    expect((await refusal(client.command('job.cancel', { meta: user, jobId: 'job_zzzzzzzzzzzz' }))).reason).toBe('NOT_FOUND');
  });

  test('one render at a time; a cancelled one leaves no file; commands are answered while it runs', async () => {
    // Half an hour of sound: long enough to still be running a moment later
    for (const first of [0, 300]) {
      await client.command('batch.apply', {
        meta: user,
        commands: Array.from({ length: 300 }, (_, i) => ({ command: 'clip.add', params: { trackId, assetId, at: { seconds: 4 + (first + i) * 3 } } })),
      });
    }
    const length = (await client.command('transport.get', { meta: user })).lengthSeconds;
    expect(length).toBe(1804);

    events.length = 0;
    const path = join(scratch, 'long.wav');
    const { job } = await client.command('render.export', { meta: user, path });
    const busy = await refusal(client.command('render.export', { meta: user }));
    expect(busy).toMatchObject({ reason: 'BUSY', data: { jobId: job.id } });

    // The project changes while the render runs. The render is of the revision it started from.
    const asked = Date.now();
    const changed = await client.command('project.setBrief', { meta: user, brief: 'Changed while a render ran.' });
    const answeredIn = Date.now() - asked;
    expect(changed.revision).toBe(job.revision + 1);
    await until('the render to report', () => (lastOf(job.id)?.progress ?? 0) > 0.01);
    const status = (await client.command('job.status', { meta: user, jobId: job.id })).job;
    expect(status).toMatchObject({ stage: 'running', revision: job.revision });
    console.log(`a command sent while a render ran was answered in ${answeredIn} ms`);
    expect(answeredIn).toBeLessThan(1000);

    const cancelled = (await client.command('job.cancel', { meta: user, jobId: job.id })).job;
    expect(cancelled.stage).toBe('cancelled');
    expect(cancelled.progress).toBeLessThan(1);
    expect(lastOf(job.id)).toEqual(cancelled); // the event came before the answer
    expect(existsSync(path)).toBe(false);
    expect(existsSync(`${path}.part`)).toBe(false);
    expect((await client.command('job.cancel', { meta: user, jobId: job.id })).job).toEqual(cancelled); // again: nothing happens

    // The next one runs
    const next = await client.command('render.export', { meta: user, path, to: { seconds: 2 } });
    await until('the render to end', () => lastOf(next.job.id)?.stage === 'done');
    expect(wavFacts(path).frames).toBe(2 * 48000);
  });

  test('a clip whose audio file is gone is silent and named once, and the rest plays', async () => {
    const short = join(scratch, 'short.wav');
    writeTone(short, 1);
    const kept = (await client.command('asset.import', { meta: user, path: short })).asset;
    const second = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Short' })).track.id;
    await client.command('clip.add', { meta: user, trackId: second, assetId: kept.id, at: { beats: 0 } });

    const lost = (await client.command('asset.list', { meta: user })).assets.find((asset) => asset.id === assetId)!;
    // The file goes missing. A file the engine has in use can't be deleted on every Windows: it is mapped into
    // memory, and Windows Server 2022 refuses where Windows 11 lets it go. So the project is copied without the
    // file and the copy is opened, as a project that comes back from a backup with one file short.
    const copy = join(scratch, 'Song with a file short');
    const left = [resolve(folder, lost.file), resolve(folder, 'cache'), resolve(folder, 'exports')];
    cpSync(folder, copy, { recursive: true, filter: (source) => !left.includes(resolve(source)) });
    await client.command('project.open', { meta: user, folder: copy });
    folder = copy;

    // The engine builds what is heard anew after a change: 601 clips play the lost file, and it is named once
    await client.command('track.setPan', { meta: user, trackId, pan: 0.1 });
    const state = await client.command('transport.get', { meta: user });
    expect(state.warnings).toHaveLength(1);
    expect(state.warnings[0]).toContain('"tone"');
    expect(state.warnings[0]).toContain('missing');
    expect(state.lengthSeconds).toBe(1); // what can still be played

    const { job } = await client.command('render.export', { meta: user });
    expect(job.warnings).toEqual(state.warnings);
    await until('the render to end', () => lastOf(job.id) !== undefined && lastOf(job.id)!.stage !== 'running');
    expect(lastOf(job.id)).toMatchObject({ stage: 'done', result: { seconds: 1 } });
  });

  test('a stretched clip is longer, plays and renders as that, and its audio is kept in the cache', async () => {
    const half = join(scratch, 'half.wav');
    writeTone(half, 1.5);
    const asset = (await client.command('asset.import', { meta: user, path: half })).asset;
    const track = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Stretched' })).track.id;
    const clip = (await client.command('clip.add', { meta: user, trackId: track, assetId: asset.id, at: { beats: 0 } })).clip;

    events.length = 0;
    const answer = await client.command('clip.setStretch', { meta: user, clipId: clip.id, stretch: { timeRatio: 2 } });
    expect(answer.playedSeconds).toBe(3);
    expect(answer.clip.stretch).toEqual({ timeRatio: 2, pitchSemitones: 0 });
    expect(answer.clip.lengthSeconds).toBe(1.5); // of the file

    // The stretched audio is made after the answer, as a job. When it is over the song is heard with it.
    const stretching = (): Job[] => events.flatMap((event) => (event.name === 'job.progress' && event.params.job.kind === 'stretch' ? [event.params.job] : []));
    await until('the stretched audio to be made', () => stretching().some((job) => job.stage !== 'running'));
    expect(stretching()[0]).toMatchObject({ kind: 'stretch', stage: 'running', progress: 0, revision: answer.revision });
    expect(stretching().at(-1)).toMatchObject({ stage: 'done', progress: 1 });
    expect(new Set(stretching().map((job) => job.id)).size).toBe(1);
    await until('the song to be shown with it', () => events.at(-1)?.name === 'transport.changed');
    const state = await client.command('transport.get', { meta: user });
    expect(state.lengthSeconds).toBe(3);
    expect(state.warnings.filter((warning) => warning.includes('stretch'))).toEqual([]);
    expect(readdirSync(join(folder, 'cache', 'stretched')).filter((name) => name.endsWith('.wav'))).toHaveLength(1);

    const { job } = await client.command('render.export', { meta: user });
    await until('the render to end', () => lastOf(job.id) !== undefined && lastOf(job.id)!.stage !== 'running');
    expect(lastOf(job.id)).toMatchObject({ stage: 'done', result: { seconds: 3 } });

    // Through markers: the file's 1.5 seconds are 2 beats, which is 1 second at 120 beats a minute
    const warped = await client.command('clip.setStretch', { meta: user, clipId: clip.id, stretch: { markers: [{ seconds: 0, beats: 0 }, { seconds: 1.5, beats: 2 }] } });
    expect(warped.playedSeconds).toBeCloseTo(1, 9);

    const refused = await refusal(client.command('clip.setStretch', { meta: user, clipId: clip.id, stretch: { timeRatio: 2, markers: [{ seconds: 0, beats: 0 }, { seconds: 1.5, beats: 2 }] } }));
    expect(refused.reason).toBe('INVALID');
    expect(refused.data.at).toBe('/stretch');

    await client.command('clip.setStretch', { meta: user, clipId: clip.id, stretch: null });
    expect((await client.command('transport.get', { meta: user })).lengthSeconds).toBe(1.5);
    await client.command('track.delete', { meta: user, trackId: track });
  });

  test('a long stretch runs beside the commands: they are answered, a render waits, and taking it back ends it', async () => {
    const long = join(scratch, 'long.wav');
    writeTone(long, 40);
    const asset = (await client.command('asset.import', { meta: user, path: long })).asset;
    const track = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Long' })).track.id;
    const clip = (await client.command('clip.add', { meta: user, trackId: track, assetId: asset.id, at: { beats: 0 } })).clip;
    const stretching = (): Job[] => events.flatMap((event) => (event.name === 'job.progress' && event.params.job.kind === 'stretch' ? [event.params.job] : []));
    const parts = (): string[] => (existsSync(join(folder, 'cache', 'stretched')) ? readdirSync(join(folder, 'cache', 'stretched')).filter((name) => name.endsWith('.part')) : []);

    events.length = 0;
    const asked = Date.now();
    await client.command('clip.setStretch', { meta: user, clipId: clip.id, stretch: { timeRatio: 1.25 } });
    const answeredAfter = Date.now() - asked;
    await until('the job to say it runs', () => stretching().length > 0);
    const job = stretching()[0]!;
    expect(job).toMatchObject({ stage: 'running', progress: 0 });

    // While it runs the engine answers, and says what is not heard yet
    const during = await client.command('transport.get', { meta: user });
    expect(during.warnings.filter((warning) => warning.includes('is being stretched'))).toHaveLength(1);
    expect((await client.command('job.status', { meta: user, jobId: job.id })).job).toMatchObject({ kind: 'stretch', stage: 'running' });
    await client.command('track.setVolume', { meta: user, trackId: track, volumeDb: -3 }); // a change in place leaves it running
    const busy = await refusal(client.command('render.export', { meta: user }));
    expect(busy).toMatchObject({ reason: 'BUSY', data: { jobId: job.id } });
    expect(await refusal(client.command('job.cancel', { meta: user, jobId: job.id }))).toMatchObject({ reason: 'UNSUPPORTED' });
    expect(stretching().at(-1)!.stage).toBe('running'); // all of that while it was still at work
    expect(answeredAfter).toBeLessThan(1000);

    // The stretch is taken back: the job ends, and leaves nothing half-made
    await client.command('history.undo', { meta: user }); // the volume
    await client.command('history.undo', { meta: user }); // the stretch
    await until('the job to end', () => stretching().some((one) => one.id === job.id && one.stage !== 'running'));
    expect(stretching().find((one) => one.id === job.id && one.stage !== 'running')).toMatchObject({ stage: 'cancelled' });
    expect(parts()).toEqual([]);
    expect((await client.command('transport.get', { meta: user })).warnings.filter((warning) => warning.includes('stretch'))).toEqual([]);

    // Asked for again it is made to the end, saying how far it is on the way
    events.length = 0;
    await client.command('history.redo', { meta: user });
    await until('the second job to end', () => stretching().some((one) => one.stage !== 'running'));
    const told = stretching();
    expect(told.at(-1)).toMatchObject({ stage: 'done', progress: 1 });
    expect(told[0]!.id).not.toBe(job.id);
    expect(told.length).toBeGreaterThan(3);
    for (let i = 1; i < told.length; i++) expect(told[i]!.progress).toBeGreaterThanOrEqual(told[i - 1]!.progress);
    await until('the song to be shown with it', () => events.at(-1)?.name === 'transport.changed');
    const after = await client.command('transport.get', { meta: user });
    expect(after.lengthSeconds).toBe(50);
    expect(after.warnings.filter((warning) => warning.includes('stretch'))).toEqual([]);
    expect(parts()).toEqual([]);

    // And now a render has all it needs
    const { job: render } = await client.command('render.export', { meta: user, from: { seconds: 45 }, to: { seconds: 46 } });
    await until('the render to end', () => lastOf(render.id) !== undefined && lastOf(render.id)!.stage !== 'running');
    expect(lastOf(render.id)).toMatchObject({ stage: 'done' });
    expect(levelDb(lastOf(render.id)!.result!.path)).toBeGreaterThan(-12); // the tone is there, 45 seconds in
    await client.command('track.delete', { meta: user, trackId: track });
  });

  test('an EQ on the master is heard in the render, by as much as it was asked for', async () => {
    const render = async (): Promise<number> => {
      const { job } = await client.command('render.export', { meta: user });
      await until('the render to end', () => lastOf(job.id) !== undefined && lastOf(job.id)!.stage !== 'running');
      expect(lastOf(job.id)).toMatchObject({ stage: 'done' });
      return levelDb(lastOf(job.id)!.result!.path);
    };
    const before = await render();

    // Everything in this project is the test tone, at 440 Hz
    const master = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.at(-1)!;
    seenByOther.length = 0;
    const { plugin } = await client.command('plugin.insert', {
      meta: user,
      trackId: master.id,
      type: 'eq',
      parameters: { 'band1.on': true, 'band1.frequencyHz': 440, 'band1.gainDb': -6, 'band1.q': 1 },
    });
    expect(plugin.parameters['band1.gainDb']).toBe(-6);
    expect(plugin.parameters['band2.gainDb']).toBe(0); // the ones not given are there too
    await until('the other client to hear of it', () => seenByOther.some((event) => event.name === 'project.changed'));
    expect(await render()).toBeCloseTo(before - 6, 1);

    const asked = await client.command('plugin.getParameters', { meta: user, pluginId: plugin.id });
    expect(asked.trackId).toBe(master.id);
    expect(asked.parameters.find((parameter) => parameter.id === 'band1.gainDb')).toMatchObject({ unit: 'dB', min: -24, max: 24 });

    const refused = await refusal(client.command('plugin.setParameters', { meta: user, pluginId: plugin.id, parameters: { 'band1.gainDb': -60 } }));
    expect(refused.reason).toBe('INVALID');
    expect(refused.data).toMatchObject({ at: '/parameters/band1.gainDb', range: { min: -24, max: 24 } });

    await client.command('plugin.bypass', { meta: user, pluginId: plugin.id, bypass: true });
    expect(await render()).toBeCloseTo(before, 2);
    await client.command('plugin.remove', { meta: user, pluginId: plugin.id });
    expect(await render()).toBeCloseTo(before, 2);
  });
});

describe.skipIf(!engineProgram)('listening without changing the project, over the WebSocket', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let loud: string;
  let quiet: string;
  let quietClip: string;
  const events: EngineEvent[] = [];
  const meters: Meter[] = [];

  // The same tone on both tracks, in step: the left side of the loud one is at -6.02 dB, of the quiet one 20 dB below
  const both = 20 * Math.log10(0.5 + 0.05);
  const onlyLoud = 20 * Math.log10(0.5);
  const onlyQuiet = 20 * Math.log10(0.05);
  const shows = (db: number) => (): boolean => meters.length >= 2 && meters.slice(-2).every((meter) => Math.abs(meter.peakDb[0] - db) < 0.3);
  const revision = async (): Promise<number> => (await client.command('project.getState', { meta: user })).summary!.revision;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-listening-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    client.onEvent((event) => events.push(event));
    client.onMeter((meter) => meters.push(meter));

    await client.command('project.create', { meta: user, folder: join(scratch, 'Song'), name: 'Song' });
    const tone = join(scratch, 'tone.wav');
    writeTone(tone, 10);
    const { asset } = await client.command('asset.import', { meta: user, path: tone });
    loud = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Loud' })).track.id;
    quiet = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Quiet' })).track.id;
    await client.command('clip.add', { meta: user, trackId: loud, assetId: asset.id, at: { seconds: 0 } });
    quietClip = (await client.command('clip.add', { meta: user, trackId: quiet, assetId: asset.id, at: { seconds: 0 } })).clip.id;
    await client.command('track.setVolume', { meta: user, trackId: quiet, volumeDb: -20 });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('a loop is set in bars or seconds, answered in both, and played round and round', async () => {
    expect(await client.command('transport.get', { meta: user })).toMatchObject({ loop: null, listening: { solo: [], mute: [] }, lengthSeconds: 10 });

    events.length = 0;
    const set = await client.command('transport.setLoop', { meta: user, loop: { from: { seconds: 1 }, to: { bar: 2 } } }); // bar 2 is at 2 s
    expect(set.loop).toEqual({ fromSeconds: 1, toSeconds: 2, fromBeats: 2, toBeats: 4 });
    expect(events.map((event) => event.name)).toEqual(['transport.changed']);

    const backwards = await refusal(client.command('transport.setLoop', { meta: user, loop: { from: { seconds: 3 }, to: { seconds: 3 } } }));
    expect(backwards).toMatchObject({ reason: 'INVALID', data: { at: '/loop/to' } });
    const beyond = await refusal(client.command('transport.setLoop', { meta: user, loop: { from: { seconds: 10 }, to: { seconds: 12 } } }));
    expect(beyond).toMatchObject({ reason: 'INVALID', data: { at: '/loop/from', range: { from: { seconds: 0 }, to: { seconds: 10 } } } });
    expect((await client.command('transport.get', { meta: user })).loop).toEqual(set.loop); // a refused one changed nothing

    meters.length = 0;
    await client.command('transport.play', { meta: user, at: { seconds: 1 } });
    await until('playback to come round twice', () => meters.filter((meter, i) => i > 0 && meter.seconds < meters[i - 1]!.seconds - 0.5).length >= 2);
    expect(Math.min(...meters.map((meter) => meter.seconds))).toBeGreaterThanOrEqual(0.95);
    expect(Math.max(...meters.map((meter) => meter.seconds))).toBeLessThanOrEqual(2.05);
    expect((await client.command('transport.get', { meta: user })).playing).toBe(true);
  });

  test('solo and mute for listening are heard at once and never reach the project', async () => {
    await until('both tracks to show on the meter', shows(both));
    const before = await revision();
    events.length = 0;

    const soloed = await client.command('transport.setListening', { meta: user, solo: [quiet] });
    expect(soloed).toMatchObject({ playing: true, listening: { solo: [quiet], mute: [] } });
    await until('the quiet track alone', shows(onlyQuiet));

    const muted = await client.command('transport.setListening', { meta: user, solo: [], mute: [quiet] });
    expect(muted.listening).toEqual({ solo: [], mute: [quiet] });
    await until('the loud track alone', shows(onlyLoud));

    // A list that is left out stays as it is
    expect((await client.command('transport.setListening', { meta: user, solo: [loud] })).listening).toEqual({ solo: [loud], mute: [quiet] });

    // Nothing of it is in the project, and nobody was told the project changed
    expect(await revision()).toBe(before);
    const { project } = await client.command('project.getState', { meta: user, detail: 'full' });
    expect(project!.tracks.map((track) => [track.solo, track.mute])).toEqual([[false, false], [false, false], [false, false]]);
    expect(events.map((event) => event.name)).toEqual(['transport.changed', 'transport.changed', 'transport.changed']);
    expect((await client.command('transport.get', { meta: user })).playing).toBe(true); // and it played on all the while

    // What does not fit is refused whole
    const master = project!.tracks.at(-1)!.id;
    const unknown = await refusal(client.command('transport.setListening', { meta: user, solo: [], mute: ['trk_000000000000'] }));
    expect(unknown).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/mute/0' } });
    expect(unknown.data.options).toHaveLength(3);
    expect(await refusal(client.command('transport.setListening', { meta: user, solo: [master] }))).toMatchObject({ reason: 'INVALID', data: { at: '/solo/0' } });
    expect((await client.command('transport.get', { meta: user })).listening).toEqual({ solo: [loud], mute: [quiet] });
  });

  test('a change of the project keeps what is listened to, and an export has none of it', async () => {
    // A change that builds the song anew: the quiet track is still muted for listening
    await client.command('clip.setGain', { meta: user, clipId: quietClip, gainDb: 0 });
    meters.length = 0;
    await until('the loud track alone, still', shows(onlyLoud));
    expect((await client.command('transport.get', { meta: user })).loop).toMatchObject({ fromSeconds: 1, toSeconds: 2 });

    // The export is the project: both tracks
    await client.command('transport.stop', { meta: user });
    events.length = 0;
    const { job } = await client.command('render.export', { meta: user });
    const last = (): Job | undefined => events.flatMap((event) => (event.name === 'job.progress' && event.params.job.id === job.id ? [event.params.job] : [])).at(-1);
    await until('the render to end', () => last() !== undefined && last()!.stage !== 'running');
    expect(last()).toMatchObject({ stage: 'done' });
    expect(levelDb(last()!.result!.path)).toBeCloseTo(both - 3.01, 1); // a sine's level is 3 dB below its top

    // A track that is deleted is no longer listened to
    await client.command('track.delete', { meta: user, trackId: quiet });
    expect((await client.command('transport.get', { meta: user })).listening).toEqual({ solo: [loud], mute: [] });
    await client.command('history.undo', { meta: user });
    expect((await client.command('transport.get', { meta: user })).listening).toEqual({ solo: [loud], mute: [] });

    // Without the loop, and with another project: nothing is left of either
    expect((await client.command('transport.setLoop', { meta: user, loop: null })).loop).toBeNull();
    await client.command('transport.setLoop', { meta: user, loop: { from: { bar: 1 }, to: { bar: 3 } } });
    await client.command('project.create', { meta: user, folder: join(scratch, 'Another'), name: 'Another' });
    expect(await client.command('transport.get', { meta: user })).toMatchObject({ loop: null, listening: { solo: [], mute: [] } });
  });
});

describe.skipIf(!engineProgram)('A/B between two states of the project, over the WebSocket', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let quietCheckpoint: string;
  const events: EngineEvent[] = [];
  const meters: Meter[] = [];

  // One tone. At the checkpoint its track is 20 dB down; as the project is now, it is at its full level
  const loudDb = 20 * Math.log10(0.5);
  const quietDb = loudDb - 20;
  const shows = (db: number) => (): boolean => meters.length >= 3 && meters.slice(-3).every((meter) => Math.abs(meter.peakDb[0] - db) < 0.3);

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-compare-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    client.onEvent((event) => events.push(event));
    client.onMeter((meter) => meters.push(meter));

    await client.command('project.create', { meta: user, folder: join(scratch, 'Song'), name: 'Song' });
    const tone = join(scratch, 'tone.wav');
    writeTone(tone, 10);
    const { asset } = await client.command('asset.import', { meta: user, path: tone });
    const { track } = await client.command('track.create', { meta: user, kind: 'audio', name: 'Tone' });
    await client.command('clip.add', { meta: user, trackId: track.id, assetId: asset.id, at: { seconds: 0 } });
    await client.command('track.setVolume', { meta: user, trackId: track.id, volumeDb: -20 });
    quietCheckpoint = (await client.command('history.checkpoint', { meta: user, name: 'Quiet' })).checkpoint.id;
    await client.command('track.setVolume', { meta: user, trackId: track.id, volumeDb: 0 });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the two sides are rendered as a job, played equally loud, switched while playing, and ended', async () => {
    await client.command('transport.setLoop', { meta: user, loop: { from: { seconds: 1 }, to: { seconds: 9 } } });
    await client.command('transport.play', { meta: user, at: { seconds: 1 } });
    await until('the project, at its full level', shows(loudDb));

    events.length = 0;
    const { job, transport } = await client.command('transport.compare', { meta: user, a: quietCheckpoint, b: null });
    expect(job).toMatchObject({ kind: 'compare', stage: 'running' });
    expect(transport.comparing).toMatchObject({ ready: false, hearing: 'a', jobId: job.id, a: { checkpoint: { name: 'Quiet' }, loudnessLufs: null }, b: { checkpoint: null } });

    await until('the comparison to be ready', () => events.some((event) => event.name === 'transport.changed' && event.params.transport.comparing?.ready === true));
    const last = events.flatMap((event) => (event.name === 'job.progress' && event.params.job.id === job.id ? [event.params.job] : [])).at(-1);
    expect(last).toMatchObject({ kind: 'compare', stage: 'done', progress: 1 });

    const ready = (await client.command('transport.get', { meta: user })).comparing!;
    expect(ready).toMatchObject({ ready: true, jobId: null, matched: true, hearing: 'a', over: { fromSeconds: 1, toSeconds: 9 } });
    expect(ready.b.loudnessLufs! - ready.a.loudnessLufs!).toBeCloseTo(20, 1);
    expect(ready.a.gainDb).toBe(0);
    expect(ready.b.gainDb).toBeCloseTo(-20, 1);

    // Both sides are played at the level of the quieter one, and it plays on through the switch
    meters.length = 0;
    await until('side a, at the quiet level', shows(quietDb));
    const heard = await client.command('transport.hear', { meta: user, side: 'b' });
    expect(heard).toMatchObject({ playing: true, comparing: { hearing: 'b' } });
    await sleep(200);
    meters.length = 0;
    await until('side b, at the same level', shows(quietDb));

    // Ended, the project is what plays: at its full level
    const ended = await client.command('transport.hear', { meta: user, side: 'project' });
    expect(ended).toMatchObject({ playing: true, comparing: null });
    meters.length = 0;
    await until('the project again, at its full level', shows(loudDb));

    const none = await refusal(client.command('transport.hear', { meta: user, side: 'b' }));
    expect(none).toMatchObject({ reason: 'INVALID', data: { at: '/side' } });
    const same = await refusal(client.command('transport.compare', { meta: user, a: null, b: null }));
    expect(same).toMatchObject({ reason: 'INVALID', data: { at: '/b' } });
  });
});
