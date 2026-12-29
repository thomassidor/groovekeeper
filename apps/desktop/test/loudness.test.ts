// What the engine measures, in the window: the loudness and true peak of the mix in the top bar, and the spectrum
// of the picked track in the detail panel, before its devices and after them. They follow the project a moment
// behind it. Driven through Playwright; the engine runs with "--device clock". What the app keeps of its own is in
// a folder of the test's.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Analysis, type Job, type Meta } from '../../../packages/protocol/src/index.ts';
import { loudness, truePeak } from '../src/window/words.ts';
import { engineProgram } from './find-engine.ts';
import { asAi, done, launch, looksAsKept, measured, sleep, until, type Running } from './in-app.ts';

const user: Meta = { source: 'user' };

// Eight seconds of a made-up tone, the same on both sides, as a 16-bit WAV
function writeSine(file: string, hz: number, level: number): void {
  const sampleRate = 48000;
  const frames = 8 * sampleRate;
  const data = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    const value = Math.round(level * Math.sin((2 * Math.PI * hz * f) / sampleRate) * Math.min(1, f / 480, (frames - 1 - f) / 480) * 32767);
    data.writeInt16LE(value, f * 4);
    data.writeInt16LE(value, f * 4 + 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([header, data]));
}

describe.skipIf(!engineProgram)('loudness and spectrum in the window', () => {
  let folder: string;
  let running: Running;
  let page: Page;
  const ids = { bass: '', lead: '', empty: '', master: '' };

  const top = (what: 'loudness' | 'peak') => page.locator(`.w-top [data-gk="${what}"]`);
  const detail = () => page.locator('.w-detail');
  const card = () => detail().locator('.c-card', { has: page.locator('[data-gk="measured"]') });
  // What was measured is said in the card of the levels, under what is set
  const rows = (): Promise<string[]> =>
    detail().locator('[data-gk="measured-rows"] .c-kv').evaluateAll((all) => all.map((row) => `${row.children[0]!.textContent}: ${row.children[1]!.textContent}`));
  const pick = async (name: string): Promise<void> => {
    await page.locator('.w-tl-rows .c-tr .c-tr-name', { hasText: new RegExp(`^${name}$`) }).click();
    await until(`${name} to be picked`, () => detail().locator('.dt-title').textContent(), (title) => title === name);
  };

  /** What the engine itself answers, asked the plain way: it has it already, from when the window asked. */
  async function engineSays(what: 'mix' | { trackId: string; where: 'output' | 'source' }): Promise<Analysis> {
    let job: Job = what === 'mix' ? (await done(page, 'analyze.mix', {})).job : (await done(page, 'analyze.track', what)).job;
    for (let i = 0; job.stage === 'running' && i < 500; i++) {
      await sleep(20);
      job = (await done(page, 'job.status', { jobId: job.id })).job;
    }
    expect(job.stage).toBe('done');
    return job.analysis!;
  }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-loudness-'));
    const project = join(folder, 'Tide');
    writeSine(join(folder, 'bass.wav'), 80, 0.4);
    writeSine(join(folder, 'lead.wav'), 1000, 0.2);

    // The song is made by an engine of the test's
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: project, name: 'Tide', bpm: 120 });
    const bass = (await client.command('asset.import', { meta: user, path: join(folder, 'bass.wav') })).asset.id;
    const lead = (await client.command('asset.import', { meta: user, path: join(folder, 'lead.wav') })).asset.id;
    ids.bass = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Bass' })).track.id;
    ids.lead = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Lead' })).track.id;
    ids.empty = (await client.command('track.create', { meta: user, kind: 'audio', name: 'Later' })).track.id;
    await client.command('clip.add', { meta: user, trackId: ids.bass, assetId: bass, at: { seconds: 0 } });
    await client.command('clip.add', { meta: user, trackId: ids.lead, assetId: lead, at: { seconds: 0 } });
    // The lead goes through a filter that takes its tone away, and is turned down: before and after are far apart
    await client.command('plugin.insert', { meta: user, trackId: ids.lead, type: 'eq', parameters: { 'lowPass.on': true, 'lowPass.frequencyHz': 300 } });
    await client.command('track.setVolume', { meta: user, trackId: ids.lead, volumeDb: -6 });
    ids.master = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((track) => track.kind === 'master')!.id;
    client.close();
    await own.stop();

    running = await launch({ project, userData: join(folder, 'user'), engine: engineProgram! });
    page = running.page;
    await page.locator('.w-tl-rows .c-tr').first().waitFor();
  });

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('the top bar says how loud the mix is and how high its true peak, as the engine measured them', async () => {
    await measured(page);
    const mix = await engineSays('mix');
    expect(mix.cached).toBe(true);
    await expect(top('loudness').textContent()).resolves.toBe(loudness(mix.loudness.integratedLufs!));
    await expect(top('peak').textContent()).resolves.toBe(truePeak(mix.peaks.trueDb!));
    await expect(top('peak').getAttribute('title')).resolves.toBe('The true peak of the whole mix');
    // As the design writes numbers: a real minus sign, one decimal, a space before the unit
    await expect(top('loudness').textContent()).resolves.toMatch(/^\u2212\d+\.\d LUFS$/);
    await expect(top('peak').textContent()).resolves.toMatch(/^\u2212\d+\.\d dBTP$/);
  });

  test('a picked track: its spectrum before its devices and after them, with its loudness, true peak and fullest band', async () => {
    await pick('Lead');
    await measured(page);
    const after = await engineSays({ trackId: ids.lead, where: 'output' });
    const before = await engineSays({ trackId: ids.lead, where: 'source' });
    expect(after.cached && before.cached).toBe(true);

    await expect(card().locator('.c-card-title').textContent()).resolves.toBe('Before and after');
    await expect(rows()).resolves.toEqual([`Loudness: ${loudness(after.loudness.integratedLufs!)}`, `True peak: ${truePeak(after.peaks.trueDb!)}`]);
    await expect(card().locator('.c-graph').getAttribute('aria-label')).resolves.toBe(
      'The spectrum of Lead alone, before its devices and fader (dashed) and after them, in bands of a third of an octave.',
    );
    // Two lines: the dashed one is the track before its filter and fader, which took most of it away
    await expect(card().locator('.c-graph .g-before').count()).resolves.toBe(1);
    expect(before.peaks.trueDb! - after.peaks.trueDb!).toBeGreaterThan(20);
    await looksAsKept(page, 'spectrum', '.w-detail');
  });

  test('the master is the mix; a track with nothing on it says so', async () => {
    await pick('Master');
    await measured(page);
    const mix = await engineSays('mix');
    await expect(card().locator('.c-card-title').textContent()).resolves.toBe('Spectrum');
    await expect(rows()).resolves.toEqual([`Loudness: ${loudness(mix.loudness.integratedLufs!)}`, `True peak: ${truePeak(mix.peaks.trueDb!)}`]);
    await expect(card().locator('.c-graph .g-before').count()).resolves.toBe(0);

    await pick('Later');
    await measured(page);
    await expect(card().locator('p').textContent()).resolves.toBe('Nothing to measure: nothing plays on this track or into it.');
    await expect(card().locator('.c-graph').count()).resolves.toBe(0);
    await expect(rows()).resolves.toEqual([]);
  });

  test('what the AI changes is measured again: the numbers follow the project', async () => {
    const was = await top('loudness').textContent();
    await asAi(running.app, 'track.setVolume', { trackId: ids.master, volumeDb: -6 }, 'Leaves room at the top.');
    await until('the top bar to be told of the change', () => page.locator('[data-gk="frame"]').getAttribute('data-measuring'), (state) => state === 'yes');
    await measured(page);
    const mix = await engineSays('mix');
    const now = await top('loudness').textContent();
    expect(now).toBe(loudness(mix.loudness.integratedLufs!));
    expect(now).not.toBe(was);
    await expect(top('peak').textContent()).resolves.toBe(truePeak(mix.peaks.trueDb!));

    // The window's own measuring never stands in the way: what it asked for gives way, and the engine answers at once
    await asAi(running.app, 'track.setVolume', { trackId: ids.master, volumeDb: -5 }, 'A little back.');
    const { job } = await done(page, 'analyze.masking', { trackIds: [ids.bass, ids.lead] });
    expect(job.kind).toBe('analyze');
    await measured(page);
    await expect(top('loudness').textContent()).resolves.toBe(loudness((await engineSays('mix')).loudness.integratedLufs!));
    expect(running.pageErrors).toEqual([]);
  });
});
