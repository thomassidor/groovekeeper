// The measurements, with the real engine program over its WebSocket: a mix, a track alone, masking between tracks,
// two checkpoints against each other, and an audio file. The engine's own tests hold the measurements against sounds
// whose answers are known; here it is the commands, the jobs, and that what is rendered is what was asked for.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type EngineEvent, type Job, type Meta, type RunningEngine } from '../src/index.ts';
import { engineProgram } from './find-engine.ts';

const user: Meta = { source: 'user' };
const agent: Meta = { source: 'agent' };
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

/** A made-up stereo sound, the same on both sides, as a 32-bit float WAV. */
function writeSound(file: string, seconds: number, at: (t: number) => number, sampleRate = 48000): void {
  const frames = Math.round(seconds * sampleRate);
  const samples = new Float32Array(frames * 2);
  for (let f = 0; f < frames; f++) samples[f * 2] = samples[f * 2 + 1] = at(f / sampleRate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 8, 28);
  header.writeUInt16LE(8, 32);
  header.writeUInt16LE(32, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.byteLength, 40);
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]));
}

const sine = (hz: number, level: number) => (t: number) => level * Math.sin(2 * Math.PI * hz * t);
/** The band a frequency is the centre of. */
const band = (bandsHz: number[], hz: number): number => bandsHz.indexOf(hz);

describe.skipIf(!engineProgram)('measurements, over the WebSocket', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let folder: string;
  const events: EngineEvent[] = [];
  const ids = { voice: '', guitar: '', bass: '', bus: '', hall: '', empty: '', voiceAsset: '', clicksAsset: '', quiet: '' };

  /** Waits for a job to end, and gives it as it ended. */
  async function ended(job: Job, timeoutMs = 60000): Promise<Job> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const now = (await client.command('job.status', { meta: user, jobId: job.id })).job;
      if (now.stage !== 'running') return now;
      if (Date.now() > end) throw new Error(`The job ${job.id} did not end in ${timeoutMs} ms.`);
      await sleep(20);
    }
  }

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-analyze-'));
    folder = join(scratch, 'Song');
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    client.onEvent((event) => events.push(event));
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('without a project there is nothing to measure', async () => {
    expect((await refusal(client.command('analyze.mix', { meta: user }))).reason).toBe('NO_PROJECT');
    expect((await refusal(client.command('asset.analyze', { meta: user, assetId: 'ast_000000000000' }))).reason).toBe('NO_PROJECT');
  });

  test('a song is made: a voice, a guitar that comes in half way, a bass, a bus and a return', async () => {
    // 120 beats a minute in four-four: a bar is two seconds. Eight seconds: a verse and a chorus of two bars each.
    await client.command('project.create', { meta: user, folder, name: 'Song', bpm: 120 });
    expect((await refusal(client.command('analyze.mix', { meta: user }))).message).toContain('no clips');

    const file = (name: string, seconds: number, at: (t: number) => number): string => {
      const path = join(scratch, `${name}.wav`);
      writeSound(path, seconds, at);
      return path;
    };
    const bring = async (name: string, seconds: number, at: (t: number) => number): Promise<string> =>
      (await client.command('asset.import', { meta: user, path: file(name, seconds, at) })).asset.id;
    const track = async (name: string, kind: 'audio' | 'bus' | 'return' = 'audio'): Promise<string> => (await client.command('track.create', { meta: user, kind, name })).track.id;

    ids.voiceAsset = await bring('voice', 8, sine(1000, 0.1));
    const guitar = await bring('guitar', 4, (t) => 0.3 * Math.sin(2 * Math.PI * 1000 * t) + 0.3 * Math.sin(2 * Math.PI * 250 * t));
    const bass = await bring('bass', 8, sine(63, 0.4));
    ids.clicksAsset = await bring('clicks', 12, (t) => {
      const since = t % 0.5;
      return since < 0.03 ? 0.8 * Math.exp(-since * 200) * Math.sin(2 * Math.PI * 1800 * since) : 0;
    });

    ids.voice = await track('Voice');
    ids.guitar = await track('Guitar');
    ids.bass = await track('Bass');
    ids.bus = await track('Band', 'bus');
    ids.hall = await track('Hall', 'return');
    ids.empty = await track('Nothing yet');
    await client.command('clip.add', { meta: user, trackId: ids.voice, assetId: ids.voiceAsset, at: { seconds: 0 } });
    await client.command('clip.add', { meta: user, trackId: ids.guitar, assetId: guitar, at: { seconds: 4 } });
    await client.command('clip.add', { meta: user, trackId: ids.bass, assetId: bass, at: { seconds: 0 } });
    await client.command('track.routeTo', { meta: user, trackId: ids.guitar, outputTrackId: ids.bus });
    await client.command('track.routeTo', { meta: user, trackId: ids.bass, outputTrackId: ids.bus });
    await client.command('track.setVolume', { meta: user, trackId: ids.bus, volumeDb: -6 });
    await client.command('track.setSend', { meta: user, trackId: ids.voice, toTrackId: ids.hall, levelDb: -12 });
    await client.command('section.create', { meta: user, name: 'Verse', startBar: 1, lengthBars: 2 });
    await client.command('section.create', { meta: user, name: 'Chorus', startBar: 3, lengthBars: 2 });
  });

  test('the mix is measured as a job, with each section by itself, and asked again it is there at once', async () => {
    events.length = 0;
    const { job } = await client.command('analyze.mix', { meta: agent });
    expect(job).toMatchObject({ kind: 'analyze', stage: 'running', progress: 0 });

    // One at a time
    const busy = await refusal(client.command('analyze.mix', { meta: agent }));
    expect(busy).toMatchObject({ reason: 'BUSY', data: { jobId: job.id } });
    expect((await refusal(client.command('render.export', { meta: user }))).reason).toBe('BUSY');

    const done = await ended(job);
    expect(done).toMatchObject({ stage: 'done', progress: 1 });
    const mix = done.analysis!;
    expect(mix).toMatchObject({ of: 'mix', checkpointId: null, fromSeconds: 0, toSeconds: null, channels: 2, cached: false, problems: [] });
    expect(mix.seconds).toBeCloseTo(8, 1);
    expect(mix.bandsHz).toHaveLength(30);
    expect(mix.spectrum).toHaveLength(30);
    expect(mix.loudness.integratedLufs).toBeLessThan(-5);
    expect(mix.loudness.integratedLufs).toBeGreaterThan(-40);
    expect(mix.peaks.trueDb!).toBeGreaterThanOrEqual(mix.peaks.sampleDb!);
    expect(mix.stereo.correlation).toBeCloseTo(1, 2);

    // The bass at 63 Hz all the way; the guitar's 250 Hz in the chorus only
    const [verse, chorus] = mix.sections;
    expect(mix.sections).toHaveLength(2);
    expect(verse).toMatchObject({ name: 'Verse', fromSeconds: 0, toSeconds: 4 });
    expect(chorus).toMatchObject({ name: 'Chorus', fromSeconds: 4, toSeconds: 8 });
    expect(verse!.spectrum[band(mix.bandsHz, 63)]).toBeGreaterThan(-20);
    expect(verse!.spectrum[band(mix.bandsHz, 250)]).toBeLessThan(-35);
    expect(chorus!.spectrum[band(mix.bandsHz, 250)]).toBeGreaterThan(-25);
    expect(chorus!.integratedLufs!).toBeGreaterThan(verse!.integratedLufs!);

    // Bar by bar, two seconds each: the chorus's two, with the guitar in them, are louder than the verse's two
    expect(mix.bars!.first).toBe(1);
    expect(mix.bars!.lufs).toHaveLength(4);
    expect(Math.min(mix.bars!.lufs[2]!, mix.bars!.lufs[3]!)).toBeGreaterThan(Math.max(mix.bars!.lufs[0]!, mix.bars!.lufs[1]!) + 1);

    // The job said how far it was, and its last word is the answer
    const said = events.flatMap((event) => (event.name === 'job.progress' && event.params.job.id === job.id ? [event.params.job] : []));
    expect(said.length).toBeGreaterThan(1);
    expect(said.at(-1)).toMatchObject({ stage: 'done', analysis: { of: 'mix' } });
    for (let i = 1; i < said.length; i++) expect(said[i]!.progress).toBeGreaterThanOrEqual(said[i - 1]!.progress);

    // The render it measured is gone; what it measured is kept
    const kept = readdirSync(join(folder, 'cache', 'analysis'));
    expect(kept.filter((name) => name.endsWith('.wav'))).toEqual([]);
    expect(kept.filter((name) => name.endsWith('.json'))).toHaveLength(1);

    const again = await client.command('analyze.mix', { meta: agent });
    expect(again.job).toMatchObject({ stage: 'done', progress: 1, analysis: { cached: true } });
    expect({ ...again.job.analysis!, cached: false }).toEqual(mix);

    // A name is not sound: the same reading. A level is: a new one.
    await client.command('track.update', { meta: user, trackId: ids.voice, name: 'Lead' });
    expect((await client.command('analyze.mix', { meta: agent })).job.stage).toBe('done');
    ids.quiet = (await client.command('history.checkpoint', { meta: user, name: 'Quiet bass' })).checkpoint.id;
    await client.command('track.setVolume', { meta: user, trackId: ids.bass, volumeDb: 6 });
    const louder = await client.command('analyze.mix', { meta: agent });
    expect(louder.job.stage).toBe('running');
    const now = (await ended(louder.job)).analysis!;
    expect(now.cached).toBe(false);
    expect(now.spectrum[band(now.bandsHz, 63)]! - mix.spectrum[band(mix.bandsHz, 63)]!).toBeCloseTo(6, 0);
  });

  test('a stretch of the mix, and the mix at a checkpoint', async () => {
    const part = (await ended((await client.command('analyze.mix', { meta: agent, from: { bar: 3 }, to: { seconds: 7 } })).job)).analysis!;
    expect(part).toMatchObject({ fromSeconds: 4, toSeconds: 7 });
    expect(part.seconds).toBeCloseTo(3, 1);
    expect(part.sections).toHaveLength(1);
    expect(part.sections[0]).toMatchObject({ name: 'Chorus', fromSeconds: 0, toSeconds: 3 });
    // Its bars are the third, and the fourth, of which half is in the stretch
    expect(part.bars).toMatchObject({ first: 3 });
    expect(part.bars!.lufs).toHaveLength(2);

    const before = (await ended((await client.command('analyze.mix', { meta: agent, checkpointId: ids.quiet })).job)).analysis!;
    expect(before.checkpointId).toBe(ids.quiet);
    // It is the mix as first measured: found, not rendered again
    expect(before.cached).toBe(true);

    expect(await refusal(client.command('analyze.mix', { meta: agent, from: { seconds: 2 }, to: { seconds: 2.2 } }))).toMatchObject({ reason: 'INVALID', data: { at: '/to' } });
    expect(await refusal(client.command('analyze.mix', { meta: agent, checkpointId: 'chk_000000000000' }))).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/checkpointId' } });
  });

  test('a track alone: after its fader, before it, a bus with what plays into it, and a return', async () => {
    const alone = async (trackId: string, where?: 'output' | 'source') => (await ended((await client.command('analyze.track', { meta: agent, trackId, ...(where ? { where } : {}) })).job)).analysis!;

    // The bass was turned up by 6 dB. Its file is a sine at 0.4: -8 dBFS.
    const bass = await alone(ids.bass);
    expect(bass).toMatchObject({ of: 'track', trackId: ids.bass, where: 'output' });
    expect(bass.peaks.sampleDb).toBeCloseTo(-2, 0);
    const source = await alone(ids.bass, 'source');
    expect(source.where).toBe('source');
    expect(source.peaks.sampleDb).toBeCloseTo(-8, 0);
    // Alone it does not go through the bus, which is 6 dB down
    expect(bass.spectrum[band(bass.bandsHz, 250)]).toBeLessThan(-50);

    // The bus: bass and guitar, 6 dB down
    const bus = await alone(ids.bus);
    expect(bus.spectrum[band(bus.bandsHz, 63)]! - bass.spectrum[band(bass.bandsHz, 63)]!).toBeCloseTo(-6, 0);
    expect(bus.spectrum[band(bus.bandsHz, 250)]).toBeGreaterThan(-35);
    expect(bus.spectrum[band(bus.bandsHz, 1000)]).toBeGreaterThan(-35);

    // The return has no effect on it, so it carries the voice as it is sent: 12 dB down, and nothing of the bass
    const voice = await alone(ids.voice);
    const hall = await alone(ids.hall);
    expect(hall.spectrum[band(hall.bandsHz, 1000)]! - voice.spectrum[band(voice.bandsHz, 1000)]!).toBeCloseTo(-12, 0);
    expect(hall.spectrum[band(hall.bandsHz, 63)]).toBeLessThan(-60);

    // Muted, a track is measured all the same, and the project stays as it is
    await client.command('track.setMute', { meta: user, trackId: ids.voice, mute: true });
    expect((await alone(ids.voice)).peaks.sampleDb).toBeCloseTo(-20, 0);
    await client.command('track.setMute', { meta: user, trackId: ids.voice, mute: false });

    const master = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((t) => t.kind === 'master')!.id;
    expect(await refusal(client.command('analyze.track', { meta: agent, trackId: master }))).toMatchObject({ reason: 'INVALID', data: { at: '/trackId' } });
    expect(await refusal(client.command('analyze.track', { meta: agent, trackId: ids.empty }))).toMatchObject({ reason: 'INVALID', data: { at: '/trackId' } });
    expect(await refusal(client.command('analyze.track', { meta: agent, trackId: 'trk_000000000000' }))).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/trackId' } });
  });

  test('masking: the voice is covered by the guitar, in the chorus, around 1 kHz', async () => {
    const { job } = await client.command('analyze.masking', { meta: agent });
    const masking = (await ended(job)).masking!;
    // The tracks with clips that are heard, by themselves: not the bus, the return or the empty one
    expect(masking.trackIds).toEqual([ids.voice, ids.guitar, ids.bass]);
    // Voice and bass were measured alone a moment ago, and what was measured then is used. The guitar is new.
    expect(masking.cached).toBe(false);
    expect(masking.pairs[0]).toMatchObject({ coveredTrackId: ids.voice, byTrackId: ids.guitar });
    expect(masking.pairs[0]!.score).toBeGreaterThan(0.3);
    expect(masking.pairs[0]!.worstBands[0]!.hz).toBe(1000);
    expect(masking.pairs[0]!.worst.fromSeconds).toBeGreaterThanOrEqual(3);
    expect(masking.pairs.some((pair) => pair.coveredTrackId === ids.bass || pair.byTrackId === ids.bass)).toBe(false);

    const two = (await ended((await client.command('analyze.masking', { meta: agent, trackIds: [ids.guitar, ids.voice] })).job)).masking!;
    expect(two.trackIds).toEqual([ids.guitar, ids.voice]);
    expect(two.cached).toBe(true);

    expect(await refusal(client.command('analyze.masking', { meta: agent, trackIds: [ids.voice, ids.empty] }))).toMatchObject({ reason: 'INVALID', data: { at: '/trackIds/1' } });
    expect(await refusal(client.command('analyze.masking', { meta: agent, trackIds: [ids.voice, 'trk_000000000000'] }))).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/trackIds/1' } });
    expect((await refusal(client.command('analyze.masking', { meta: agent, trackIds: [ids.voice] }))).reason).toBe('INVALID');
  });

  test('two states against each other: what the louder bass did to the mix', async () => {
    const { job } = await client.command('analyze.compare', { meta: agent, a: ids.quiet, b: null });
    const comparison = (await ended(job)).comparison!;
    expect(comparison.a.checkpointId).toBe(ids.quiet);
    expect(comparison.b.checkpointId).toBeNull();
    // Both mixes were measured before
    expect(comparison.cached).toBe(true);
    expect(comparison.difference.spectrum[band(comparison.bandsHz, 63)]).toBeCloseTo(6, 0);
    expect(comparison.difference.spectrum[band(comparison.bandsHz, 1000)]).toBeCloseTo(0, 0);
    expect(comparison.difference.integratedLufs!).toBeGreaterThan(0);
    expect(comparison.difference.truePeakDb!).toBeGreaterThan(0);
    expect(comparison.words.join(' ')).toContain('higher');

    // Nothing was played or shown for it
    expect((await client.command('transport.get', { meta: user })).comparing).toBeNull();
    expect(await refusal(client.command('analyze.compare', { meta: agent, a: null, b: null }))).toMatchObject({ reason: 'INVALID', data: { at: '/b' } });
    expect(await refusal(client.command('analyze.compare', { meta: agent, a: null, b: 'chk_000000000000' }))).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/b' } });
  });

  test('an audio file: its levels, and its tempo and key with how sure they are', async () => {
    const { job } = await client.command('asset.analyze', { meta: agent, assetId: ids.clicksAsset });
    expect(job.kind).toBe('analyze');
    const clicks = (await ended(job)).analysis!;
    expect(clicks).toMatchObject({ of: 'asset', assetId: ids.clicksAsset, sections: [], cached: false });
    expect(clicks.seconds).toBeCloseTo(12, 2);
    expect(clicks.tempo!.bpm).toBeCloseTo(120, 0);
    expect(clicks.tempo!.toConfirm).toBe(false);
    expect(clicks.tempo!.onsets).toBe(23);
    expect(clicks.key).toBeDefined();

    // A steady tone has no tempo, and nothing to confirm
    const voice = (await ended((await client.command('asset.analyze', { meta: agent, assetId: ids.voiceAsset })).job)).analysis!;
    expect(voice.tempo).toMatchObject({ bpm: null, toConfirm: false });
    expect(voice.peaks.sampleDb).toBeCloseTo(-20, 0);

    expect((await client.command('asset.analyze', { meta: agent, assetId: ids.clicksAsset })).job).toMatchObject({ stage: 'done', analysis: { cached: true } });
    expect(await refusal(client.command('asset.analyze', { meta: agent, assetId: 'ast_000000000000' }))).toMatchObject({ reason: 'NOT_FOUND', data: { at: '/assetId' } });
  });

  test('a measurement can be cancelled, and it ends when its project is closed', async () => {
    // A long song, so that the render is still running when the next command comes
    const long = join(scratch, 'long.wav');
    writeSound(long, 240, sine(330, 0.2));
    const asset = (await client.command('asset.import', { meta: user, path: long })).asset.id;
    await client.command('clip.add', { meta: user, trackId: ids.empty, assetId: asset, at: { seconds: 0 } });

    const first = await client.command('analyze.mix', { meta: agent });
    expect(first.job.stage).toBe('running');
    const cancelled = (await client.command('job.cancel', { meta: user, jobId: first.job.id })).job;
    expect(cancelled.stage).toBe('cancelled');
    expect(readdirSync(join(folder, 'cache', 'analysis')).filter((name) => name.endsWith('.wav'))).toEqual([]);

    // One that was asked for as giving way does: to a measurement, to a render, and not to another of its kind
    const gives = await client.command('analyze.mix', { meta: user, background: true });
    expect(gives.job.stage).toBe('running');
    expect((await refusal(client.command('analyze.track', { meta: user, trackId: ids.voice, background: true }))).reason).toBe('BUSY');
    const taken = await client.command('analyze.track', { meta: agent, trackId: ids.voice });
    expect(taken.job.id).not.toBe(gives.job.id);
    const gave = (await client.command('job.status', { meta: user, jobId: gives.job.id })).job;
    expect(gave.stage).toBe('cancelled');
    expect(gave.warnings.join(' ')).toContain('gave way');
    await ended(taken.job);
    const givesToo = await client.command('analyze.mix', { meta: user, background: true });
    const exported = await client.command('render.export', { meta: user, to: { seconds: 2 } });
    expect((await client.command('job.status', { meta: user, jobId: givesToo.job.id })).job.stage).toBe('cancelled');
    expect((await ended(exported.job)).stage).toBe('done');

    // The engine is free again
    const second = await client.command('analyze.track', { meta: agent, trackId: ids.empty });
    expect(second.job.stage).toBe('running');
    const elsewhere = join(scratch, 'Other');
    await client.command('project.create', { meta: user, folder: elsewhere, name: 'Other' });
    const after = (await client.command('job.status', { meta: user, jobId: second.job.id })).job;
    expect(after.stage).toBe('cancelled');
    expect(after.warnings).toContain('The project was closed.');
    expect(existsSync(join(elsewhere, 'cache', 'analysis'))).toBe(false);
  });
});
