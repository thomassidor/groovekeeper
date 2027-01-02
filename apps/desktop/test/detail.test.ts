// The detail panel in the app: a picked track's effects as cards, with the values the engine has, the EQ's curve,
// and the track's levels. With a made-up song behind it that has every bundled effect on some track, and the test
// plugin as a third-party one: once well, once as a plugin that stops the engine, once not installed.
// Driven through Playwright; the engine runs with "--device clock". What the app keeps of its own is in a folder
// of the test's.
import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EFFECTS, EngineClient, startEngine, type EngineEvent, type Meta, type Project, type Track } from '../../../packages/protocol/src/index.ts';
import { testPluginFolder } from '../../../packages/protocol/test/find-engine.ts';
import { deviceCards, kindOf, levelRows } from '../src/window/detail/cards.ts';
import { engineProgram } from './find-engine.ts';
import { appFolder, done, launch, looksAsKept, sleep, until, type Running } from './in-app.ts';

const user: Meta = { source: 'user' };
const minus = '\u2212';
const bpm = 96;

// Four bars of a tone that swells and falls, as a 16-bit WAV. Made up: nothing is recorded.
function writeTone(file: string): void {
  const sampleRate = 48000;
  const frames = Math.round(((4 * 4 * 60) / bpm) * sampleRate);
  const data = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    const value = Math.round(Math.sin((2 * Math.PI * 196 * f) / sampleRate) * (0.35 + 0.3 * Math.sin((f / frames) * Math.PI)) * Math.min(1, f / 480, (frames - 1 - f) / 480) * 32767);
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

interface ShownCard {
  n: string;
  title: string;
  labs: string[];
  rows: string[];
  words: string[];
  buttons: string[];
  graph: string | null;
}

describe.skipIf(!engineProgram || !testPluginFolder)('the detail panel, with a song that has every effect', () => {
  let folder: string;
  let project: string;
  let running: Running;
  let page: Page;
  const ids: Record<string, string> = {};

  const detail = () => page.locator('.w-detail');
  const header = (name: string) => page.locator('.w-tl-rows .c-tr', { has: page.locator('.c-tr-name', { hasText: new RegExp(`^${name}$`) }) });
  const state = async (): Promise<Project> => (await done(page, 'project.getState', { detail: 'full' })).project!;
  const trackOf = (song: Project, name: string): Track => song.tracks.find((track) => track.name === name)!;

  // What the panel shows, read from the page: its first line, and each card with its rows
  const head = (): Promise<string[]> => detail().locator('.dt-head > :not(.sw)').allTextContents();
  // The cards of the devices alone, in their order: each has its place in the chain written on it
  const shownDevices = () => detail().locator('.dt-body > .c-card:has(.c-card-n)');
  const cards = (): Promise<ShownCard[]> =>
    detail()
      // The devices and the levels. What was measured has a test of its own (loudness.test.ts). In the panel the
      // levels stand first, before the devices; here they come last, so that a device's number is its place.
      .locator('.dt-body > .c-card:not(:has([data-gk="measured"]))')
      .evaluateAll((all) =>
        [...all.slice(1), all[0]!].map((card) => ({
          n: card.querySelector('.c-card-n')?.textContent ?? '',
          title: card.querySelector('.c-card-title')!.textContent ?? '',
          labs: [...card.querySelectorAll('.c-card-head .lab, .c-card-sub .lab, .c-card-sub .c-tag')].map((one) => one.textContent ?? ''),
          rows: [...card.querySelectorAll('.c-kv')].filter((row) => !row.closest('[data-gk="measured-rows"]')).map((row) => `${row.children[0]!.textContent}: ${row.children[1]!.textContent}`),
          words: [...card.querySelectorAll('p, .c-state b')].map((one) => one.textContent ?? ''),
          buttons: [...card.querySelectorAll('.c-btn')].map((one) => `${one.textContent}${one.getAttribute('aria-disabled') === 'true' ? ' (not now)' : ''}`),
          graph: card.querySelector('.c-graph')?.getAttribute('aria-label') ?? null,
        })),
      );

  async function pick(name: string): Promise<void> {
    const picked = (): Promise<boolean> => header(name).evaluate((element) => element.classList.contains('is-selected'));
    if (!(await picked())) await header(name).locator('.c-tr-name').click();
    await until(`${name} to be picked`, async () => (await head())[0], (title) => title === name);
  }

  // What the window should say of a track, worked out from what the engine has
  function expected(song: Project, name: string, installed: string[]): Array<Pick<ShownCard, 'n' | 'title' | 'rows'>> {
    const track = trackOf(song, name);
    const devices = deviceCards(track, song, { fell: [], installed: new Set(installed) });
    return [...devices.map((card) => ({ n: String(card.n), title: card.title, rows: card.rows.map((row) => `${row.name}: ${row.value}`) })), { n: '', title: 'Levels', rows: levelRows(track, song).map((row) => `${row.name}: ${row.value}`) }];
  }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-detail-'));
    project = join(folder, 'Paper Boats');
    const plugins = join(folder, 'plugins');
    copyPlugin(testPluginFolder!, plugins, 'GK Test Gain');
    copyPlugin(testPluginFolder!, plugins, 'GK Falls');

    // The song is made by an engine of the test's, which keeps the plugins it finds where the app's engine will
    // look for them
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    const events: EngineEvent[] = [];
    client.onEvent((event) => events.push(event));
    const { job } = await client.command('plugin.scan', { meta: user, folders: [plugins] });
    await until('the scan to end', async () => events.some((event) => event.name === 'job.progress' && event.params.job.id === job.id && event.params.job.stage !== 'running'), (ended) => ended, 90000);
    const found = (await client.command('plugin.list', { meta: user })).plugins;
    expect(found).toHaveLength(2);
    const falls = found.find((plugin) => plugin.file.includes('GK Falls'))!;
    const well = found.find((plugin) => plugin !== falls)!;

    await client.command('project.create', { meta: user, folder: project, name: 'Paper Boats', bpm });
    await client.command('section.create', { meta: user, name: 'Verse', startBar: 1, lengthBars: 8 });
    await client.command('section.create', { meta: user, name: 'Chorus', startBar: 9, lengthBars: 8 });
    const tone = join(folder, 'tone.wav');
    writeTone(tone);
    const assetId = (await client.command('asset.import', { meta: user, path: tone })).asset.id;

    const make = async (name: string, kind: 'audio' | 'bus' | 'return', clips = 0): Promise<string> => {
      const { track } = await client.command('track.create', { meta: user, kind, name });
      for (let i = 0; i < clips; i++) await client.command('clip.add', { meta: user, trackId: track.id, assetId, at: { bar: 1 + i * 4 } });
      ids[name] = track.id;
      return track.id;
    };
    const insert = async (track: string, type: string, parameters?: Record<string, number | boolean | string | null>, plugin?: string): Promise<string> =>
      (await client.command('plugin.insert', { meta: user, trackId: ids[track]!, type, ...(parameters ? { parameters } : {}), ...(plugin ? { plugin } : {}) })).plugin.id;

    await make('Kick', 'audio', 4);
    await make('Lead vocal', 'audio', 2);
    await make('Guitar', 'audio', 3);
    await make('Tape', 'audio', 1);
    await make('Plain', 'audio', 1);
    await make('Vocals', 'bus');
    await make('Reverb', 'return');
    ids.Master = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((track) => track.kind === 'master')!.id;

    await insert('Kick', 'gate', { thresholdDb: -32, attackMs: 0.5 });
    ids.vocalEq = await insert('Lead vocal', 'eq', {
      'highPass.on': true,
      'highPass.frequencyHz': 90,
      'band4.on': true,
      'band4.frequencyHz': 3100,
      'band4.gainDb': -3,
      'band4.q': 1.4,
      'band7.on': true,
      'band7.shape': 'highShelf',
      'band7.frequencyHz': 9000,
      'band7.gainDb': 2,
    });
    ids.vocalCompressor = await insert('Lead vocal', 'compressor', { thresholdDb: -16, ratio: 2.5, attackMs: 30, sidechainTrackId: ids.Kick! });
    await insert('Lead vocal', 'deEsser', { frequencyHz: 6500 });
    await insert('Guitar', 'eq', { 'band3.on': true, 'band3.frequencyHz': 400, 'band3.gainDb': -2.5, 'band3.q': 1 });
    await insert('Guitar', 'saturation', { driveDb: 9 });
    ids.guitarPlugin = await insert('Guitar', 'vst3', undefined, well.id);
    // The one that falls is switched off until its test: played, it takes the engine with it. It comes in switched
    // off, in one command: put in first and switched off after, it was once asked for sound in between (the engine
    // of this setup went away in one of three runs of all the tests at once).
    ids.tapePlugin = (await client.command('plugin.insert', { meta: user, trackId: ids.Tape!, type: 'vst3', plugin: falls.id, bypass: true })).plugin.id;
    await insert('Vocals', 'busCompressor', { thresholdDb: -14, ratio: 2 });
    await insert('Vocals', 'stereoWidth', { widthPercent: 120, 'monoBelow.on': true, 'monoBelow.frequencyHz': 150 });
    ids.busEq = await insert('Vocals', 'eq', { 'highPass.on': true });
    await client.command('plugin.bypass', { meta: user, pluginId: ids.busEq, bypass: true });
    await insert('Reverb', 'reverb', { decaySeconds: 2.4 });
    await insert('Reverb', 'delay', { note: '1/8 dotted', feedbackPercent: 25 });
    await insert('Reverb', 'glitch', { mode: 'tapeStop', stopBeats: 2 });
    await insert('Reverb', 'sweep', { direction: 'open', beats: 8 });
    await insert('Master', 'limiter', { ceilingDb: -1 });

    await client.command('track.routeTo', { meta: user, trackId: ids['Lead vocal']!, outputTrackId: ids.Vocals! });
    await client.command('track.setVolume', { meta: user, trackId: ids['Lead vocal']!, volumeDb: -6.5 });
    await client.command('track.setPan', { meta: user, trackId: ids.Guitar!, pan: -0.3 });
    await client.command('track.setSend', { meta: user, trackId: ids['Lead vocal']!, toTrackId: ids.Reverb!, levelDb: -18 });
    await client.command('automation.setPoints', { meta: user, trackId: ids.Vocals!, target: { kind: 'volume' }, points: [{ beat: 0, value: -4 }, { beat: 32, value: -1.5 }, { beat: 64, value: -4 }] });
    client.close();
    await own.stop();

    running = await launch({ project, userData: join(folder, 'user'), engine: engineProgram! });
    page = running.page;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    await page.evaluate('document.fonts.ready.then(() => undefined)');
  }, 300000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('with no track picked it shows the whole song: how loud against the target, what is in it, how wide; live while it plays', async () => {
    expect(await detail().getAttribute('aria-label')).toBe('The whole song');
    expect(await head()).toEqual(['Paper Boats', 'the whole song']);
    expect(await detail().locator('.dt-body > .c-card .c-card-title').allTextContents()).toEqual(['Loudness', 'Spectrum', 'Stereo']);
    const rows = (within: string): Promise<string[]> => detail().locator(`${within} .c-kv`).evaluateAll((all) => all.map((row) => `${row.children[0]!.textContent}: ${row.children[1]!.textContent}`));
    const width = /(mono|narrow|wide|very wide|out of phase|one side only)/.source;

    // What was measured of the mix, against what the song is mastered for
    await until('the mix to be measured', () => rows('[data-gk="song-loudness"]'), (all) => all.length === 3, 60000);
    await expect(detail().locator('.c-card', { hasText: 'Loudness' }).locator('.c-card-head .lab').allTextContents()).resolves.toEqual(['for streaming: \u221214.0 LUFS']);
    const loud = await rows('[data-gk="song-loudness"]');
    expect(loud[0]).toMatch(/^Loudness: \u2212\d+\.\d LUFS$/);
    expect(loud[1]).toMatch(/^To the target: (on target|\d+\.\d LU (under|over))$/);
    expect(loud[2]).toMatch(/^True peak: \u2212?\d+\.\d dBTP$/);
    const stereo = await rows('[data-gk="song-stereo"]');
    expect(stereo[0]).toMatch(new RegExp(`^Over the song: ${width}$`));
    expect(stereo[1]).toMatch(/^Lost in mono: (\u2212?\d+\.\d dB|nothing to add)$/);
    await until('the spectrum of the mix', () => detail().locator('[data-gk="measured"] .c-graph').getAttribute('aria-label'), (label) => label === 'The spectrum of the whole mix, in bands of a third of an octave.');

    // Nothing plays: no level and no width this moment
    const now = async (name: string): Promise<string> => (await rows('.c-card')).find((row) => row.startsWith(`${name}: `))!.slice(name.length + 2);
    expect(await now('Peak now')).toBe('no signal');
    expect(await now('Width now')).toBe('no signal');
    await looksAsKept(page, 'detail-song', '.w-detail');

    // While it plays, both are told as they are
    await done(page, 'transport.play', { at: { bar: 1 } });
    await until('the level now', () => now('Peak now'), (words) => /^\u2212?\d+\.\d dB$/.test(words), 30000);
    await until('the width now', () => now('Width now'), (words) => new RegExp(`^${width}$`).test(words), 30000);
    await done(page, 'transport.stop');
    await done(page, 'transport.seek', { at: { bar: 1 } });
    await until('no width when it stands', () => now('Width now'), (words) => words === 'no signal');
  });

  test('a picked track: its name, what kind it is, its effects in order and its levels', async () => {
    await pick('Lead vocal');
    expect(await head()).toEqual(['Lead vocal', 'audio \u00b7 2 clips \u00b7 into Vocals']);
    expect(await detail().getAttribute('aria-label')).toBe('Selected track');

    const shown = await cards();
    expect(shown.map((card) => `${card.n} ${card.title}`.trim())).toEqual(['1 EQ', '2 Compressor', '3 De-esser', 'Levels']);
    expect(shown[0]!.rows).toEqual(['High-pass: 90 Hz, 12 dB/oct', `Cut at 3.1 kHz: ${minus}3.0 dB, Q 1.4`, 'High shelf at 9.0 kHz: 2.0 dB, Q 0.71']);
    expect(shown[0]!.graph).toBe(`EQ curve: high-pass, 90 Hz, 12 dB/oct; cut at 3.1 kHz, ${minus}3.0 dB, Q 1.4; high shelf at 9.0 kHz, 2.0 dB, Q 0.71.`);
    expect(shown[1]!.rows).toEqual([`Threshold: ${minus}16.0 dB`, 'Ratio: 2.5 : 1', 'Knee: 6.0 dB', 'Attack: 30 ms', 'Release: 120 ms', 'Make-up gain: 0.0 dB', 'Mix: 100 %', 'Sidechain: Kick']);
    expect(shown[2]!.rows).toEqual(['Frequency: 6.5 kHz', `Threshold: ${minus}30.0 dB`, 'Most it takes away: 8.0 dB']);
    expect(shown[3]!.rows).toEqual([`Volume: ${minus}6.5 dB`, 'Pan: centre', `To Reverb: ${minus}18.0 dB`, 'Peak now: no signal']);
    // As they stand in the panel: the levels and what was measured first, where they are seen without moving
    // along the row, then the devices
    await until('the cards in their order', () => detail().locator('.dt-body > .c-card .c-card-title').allTextContents(), (titles) => titles.join() === 'Levels,Spectrum,EQ,Compressor,De-esser');

    // The curve is drawn at the size of its drawing, through all its places, and stays inside its graph
    const graph = detail().locator('.c-graph');
    expect(await graph.evaluate((svg) => [svg.getAttribute('width'), svg.getAttribute('height')])).toEqual(['266', '104']);
    const curve = (await graph.locator('.g-after').getAttribute('d'))!;
    const places = [...curve.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((found) => [Number(found[1]), Number(found[2])] as const);
    expect(places).toHaveLength(121);
    // It dips at 3.1 kHz, and is lowest of all at the far left, under the high-pass
    const at = (hz: number): number => places.reduce((best, place) => (Math.abs(place[0] - (Math.log10(hz / 20) / 3) * 266) < Math.abs(best[0] - (Math.log10(hz / 20) / 3) * 266) ? place : best))[1];
    expect(at(3100)).toBeGreaterThan(at(1000) + 8);
    expect(at(20)).toBeGreaterThan(at(3100));
    // and lies about the middle line where it does nothing much
    expect(Math.abs(at(1000) - 52)).toBeLessThan(2);

    // Nothing in the panel reaches outside it
    const [panel, body] = await Promise.all([detail().boundingBox(), detail().locator('.dt-body').boundingBox()]);
    expect(panel!.height).toBe(236);
    for (const card of await detail().locator('.dt-body > .c-card').all()) {
      const box = (await card.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(body!.y + body!.height + 0.5);
      for (const row of await card.locator('.c-kv').all()) {
        const line = (await row.boundingBox())!;
        expect(line.y + line.height, await row.textContent() ?? '').toBeLessThanOrEqual(box.y + box.height);
        expect(line.x + line.width, await row.textContent() ?? '').toBeLessThanOrEqual(box.x + box.width + 0.5);
      }
    }
    await looksAsKept(page, 'detail-vocal', '.w-detail');
    expect(running.pageErrors).toEqual([]);
  });

  test('more cards than the panel is wide: the wheel moves along them, and another track starts at its first', async () => {
    await pick('Lead vocal');
    const row = detail().locator('.dt-body');
    const at = (): Promise<number> => row.evaluate((element) => element.scrollLeft);
    const [wide, shown] = await row.evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(wide).toBeGreaterThan(shown!);
    expect(await at()).toBe(0);

    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 2000);
    // To the end: the last card is all there
    await until('the end of the row', at, (left) => left === wide! - shown!);
    const levels = (await detail().locator('.dt-body > .c-card').last().boundingBox())!;
    expect(levels.x + levels.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    await page.mouse.wheel(0, -300);
    await until('a part of the way back', at, (left) => left === wide! - shown! - 300);

    await pick('Kick');
    expect(await at()).toBe(0);
    // A row that fits is not moved, and the wheel is left to whatever is under it
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await pick('Lead vocal');
    expect(await at()).toBe(0);
  });

  test('every track: each card says what the engine has for that effect, and every bundled effect is on one', async () => {
    const song = await state();
    const installed = (await done(page, 'plugin.list')).plugins.map((plugin) => plugin.id);
    expect(installed).toHaveLength(2);
    const seen = new Set<string>();

    for (const track of song.tracks) {
      await pick(track.name);
      const wanted = expected(song, track.name, installed);
      const shown = await until(`the cards of ${track.name}`, cards, (all) => all.length === Math.max(wanted.length, 2));
      expect((await head())[1], track.name).toBe(kindOf(track, song));
      if (track.plugins.length === 0) {
        expect(shown.map((card) => card.title), track.name).toEqual(['Devices', 'Levels']);
        expect(shown[0]!.words, track.name).toEqual(['No devices yet', 'The Mix stage adds EQ, compression and space where needed.']);
        continue;
      }
      for (const [i, card] of wanted.entries()) {
        const plugin = track.plugins[i];
        expect([shown[i]!.n, shown[i]!.title], `${track.name}, card ${i + 1}`).toEqual([card.n, card.title]);
        // A third-party plugin's values are the plugin's own words, read further down
        if (plugin?.type === 'vst3') continue;
        // The levels have the level of this moment under them
        expect(card.title === 'Levels' ? shown[i]!.rows.slice(0, -1) : shown[i]!.rows, `${track.name}: ${card.title}`).toEqual(card.rows);
        if (plugin && !plugin.bypass) seen.add(plugin.type);
      }
    }
    expect([...seen].sort()).toEqual(EFFECTS.map((effect) => effect.type).filter((type) => type !== 'eq' || seen.has('eq')).sort());
    expect(seen.size).toBe(12);
    expect(running.pageErrors).toEqual([]);
  });

  test('an EQ with one thing switched on is the drawn card: the curve, and the one value under it', async () => {
    await pick('Guitar');
    const eq = shownDevices().first();
    expect(await eq.evaluate((card) => [...card.children].map((child) => child.className.baseVal ?? child.className))).toEqual(['c-card-head', 'c-graph', 'c-kv']);
    expect((await cards())[0]!.rows).toEqual([`Cut at 400 Hz: ${minus}2.5 dB, Q 1`]);
    expect((await cards()).at(-1)!.rows).toEqual(['Volume: 0.0 dB', 'Pan: 30 L', 'Peak now: no signal']);
  });

  test('a bus: what plays into it, a bypassed effect without its values, and a level that a lane moves', async () => {
    await pick('Vocals');
    expect(await head()).toEqual(['Vocals', 'bus \u00b7 Lead vocal']);
    const shown = await cards();
    expect(shown.map((card) => card.title)).toEqual(['Bus compressor', 'Stereo width', 'EQ', 'Levels']);
    expect(shown[1]!.rows).toEqual(['Width: 120 %', 'Mono below: 150 Hz']);
    expect(shown[2]).toMatchObject({ labs: ['Bypassed'], rows: [], words: ['Bypassed. Its settings are kept.'], graph: null });
    expect(shown[3]!.rows).toEqual([`Volume: ${minus}4.0 to ${minus}1.5 dB`, 'Pan: centre', 'Peak now: no signal']);
    await looksAsKept(page, 'detail-bus', '.w-detail');

    await pick('Reverb');
    expect(await head()).toEqual(['Reverb', 'return \u00b7 from Lead vocal']);
    expect((await cards())[1]!.rows).toEqual(['Note: 1/8 dotted', 'Feedback: 25 %', 'Ping-pong: off', 'Low cut: 20 Hz', 'High cut: 20.0 kHz', 'Mix: 30 %']);
  });

  test('what changes in the engine changes in the panel: a value, a curve, a bypass, an effect more and one less', async () => {
    await pick('Lead vocal');
    const curve = (): Promise<string | null> => detail().locator('.c-graph .g-after').getAttribute('d');
    const before = await curve();

    await done(page, 'plugin.setParameters', { pluginId: ids.vocalCompressor!, parameters: { thresholdDb: -21.5, sidechainTrackId: null } });
    await until('the new threshold', async () => (await cards())[1]!.rows, (rows) => rows[0] === `Threshold: ${minus}21.5 dB` && rows.at(-1) === 'Sidechain: none');

    await done(page, 'plugin.setParameters', { pluginId: ids.vocalEq!, parameters: { 'band4.gainDb': -6 } });
    await until('the deeper cut', async () => (await cards())[0]!.rows[1], (row) => row === `Cut at 3.1 kHz: ${minus}6.0 dB, Q 1.4`);
    expect(await curve()).not.toBe(before);

    await done(page, 'plugin.bypass', { pluginId: ids.vocalEq!, bypass: true });
    await until('the EQ bypassed', async () => (await cards())[0]!, (card) => card.labs.includes('Bypassed') && card.graph === null);
    await done(page, 'plugin.bypass', { pluginId: ids.vocalEq!, bypass: false });
    await until('the EQ back', async () => (await cards())[0]!, (card) => card.graph !== null);

    const { plugin } = await done(page, 'plugin.insert', { trackId: ids['Lead vocal']!, type: 'limiter' });
    await until('a fourth effect', async () => (await cards()).map((card) => card.title), (titles) => titles.join() === 'EQ,Compressor,De-esser,Limiter,Levels');
    await done(page, 'plugin.remove', { pluginId: plugin.id });
    await until('three again', async () => (await cards()).map((card) => card.title), (titles) => titles.join() === 'EQ,Compressor,De-esser,Levels');

    // Undo is a change like any other
    await done(page, 'history.undo');
    await until('the limiter back by undo', async () => (await cards()).length, (count) => count === 5);
    await done(page, 'history.undo');
    await until('and gone again', async () => (await cards()).length, (count) => count === 4);

    await done(page, 'track.setMute', { trackId: ids['Lead vocal']!, mute: true });
    await until('the mute in the mix', async () => (await cards()).at(-1)!.rows.at(-2), (row) => row === 'Mix mute: on');
    await done(page, 'track.setMute', { trackId: ids['Lead vocal']!, mute: false });
    expect(running.pageErrors).toEqual([]);
  });

  test('the master shows the level of the mix while it plays, and no signal when it does not', async () => {
    await pick('Master');
    expect((await cards()).map((card) => card.title)).toEqual(['Limiter', 'Levels']);
    expect((await cards())[1]!.rows.at(-1)).toBe('Peak now: no signal');
    const lit = (): Promise<number> => detail().locator('.c-meter .m-level, .c-meter .m-hot').count();
    expect(await lit()).toBe(0);

    await done(page, 'transport.play', { at: { seconds: 0 } });
    await until('a level', async () => (await cards())[1]!.rows.at(-1)!, (row) => /^Peak now: \u2212\d+\.\d dB$/.test(row));
    expect(await lit()).toBeGreaterThan(5);
    await done(page, 'transport.stop');
    await until('no signal again', async () => (await cards())[1]!.rows.at(-1), (row) => row === 'Peak now: no signal');
    expect(await lit()).toBe(0);

    // Any other track shows its own level, after its fader: in the panel, and as a small meter in the list of tracks
    await pick('Kick');
    expect((await cards()).at(-1)!.rows.at(-1)).toBe('Peak now: no signal');
    const inList = (): Promise<number> => page.locator('.w-tl-rows .tr-level .m-level, .w-tl-rows .tr-level .m-hot').count();
    expect(await inList()).toBe(0);
    await done(page, 'transport.play', { at: { seconds: 0 } });
    await until('the kick\'s own level', async () => (await cards()).at(-1)!.rows.at(-1)!, (row) => /^Peak now: \u2212\d+\.\d dB$/.test(row));
    await until('meters in the list of tracks', inList, (count) => count > 0);
    // What sounds this moment is filled in behind the lines of the track's graphs
    await until('the sound behind a graph', () => detail().locator('.c-graph .g-live').count(), (count) => count > 0);
    await done(page, 'transport.stop');
    await until('no signal again', async () => (await cards()).at(-1)!.rows.at(-1), (row) => row === 'Peak now: no signal');
    expect(await inList()).toBe(0);
    expect(await detail().locator('.c-graph .g-live').count()).toBe(0);
  });

  test('a third-party plugin: who made it, what it shows for its values, and its own window', async () => {
    await pick('Guitar');
    const card = async (): Promise<ShownCard> => (await cards())[2]!;
    const shown = await until('the plugin\'s values', card, (one) => one.rows.length > 0);
    expect(shown.title).toBe('GK Test Gain');
    expect(shown.labs[0]).toMatch(/^VST3 \u00b7 .+/);
    expect(shown.buttons).toEqual(['Open its window']);
    // What the plugin shows, in its own words: the same the engine answers with
    const answer = await done(page, 'plugin.getParameters', { pluginId: ids.guitarPlugin! });
    expect(answer.profile!.length).toBeGreaterThan(0);
    expect(shown.rows.map((row) => row.split(': ')[0])).toEqual(answer.profile!.map((parameter) => parameter.name));
    expect(shown.rows.find((row) => row.startsWith('Drive: '))).toBe('Drive: 0.0 dB');

    // A value set in the engine is read anew
    await done(page, 'plugin.setParameters', { pluginId: ids.guitarPlugin!, parameters: { [answer.profile!.find((parameter) => parameter.name === 'Drive')!.id]: '6 dB' } });
    await until('the new drive', async () => (await card()).rows.find((row) => row.startsWith('Drive: ')), (row) => row === 'Drive: 6.0 dB');

    // Its window is the engine's, not the page's: the button asks for it, and nothing is refused
    await detail().locator('.c-btn', { hasText: 'Open its window' }).click();
    await sleep(300);
    expect(await page.locator('[data-gk="refused"]').count()).toBe(0);
    expect((await done(page, 'plugin.openWindow', { pluginId: ids.guitarPlugin!, open: false })).window.open).toBe(false);
  });

  test('a plugin that stops the engine: its card says so, and "Try again" switches it on', async () => {
    await pick('Tape');
    // Switched off by hand, it is bypassed and nothing more
    expect((await cards())[0]).toMatchObject({ title: 'GK Test Gain', labs: [expect.stringMatching(/^VST3/), 'Bypassed'], buttons: [] });
    await done(page, 'plugin.bypass', { pluginId: ids.tapePlugin!, bypass: false });
    await until('the plugin switched on', async () => (await cards())[0]!, (card) => card.buttons.join() === 'Open its window');
    // The engine runs the tracks side by side. If it is inside the guitar's plugin at the moment this one ends it,
    // both are taken for the one that did it, and both are bypassed: better one too many than the wrong one. That
    // is not what is looked at here, so the guitar's is off for the while.
    await done(page, 'plugin.bypass', { pluginId: ids.guitarPlugin!, bypass: true });
    const first = await page.locator('[data-gk="engine"]').getAttribute('data-pid');

    await page.evaluate(() => void (globalThis as unknown as { gk: { command(name: string, params: object): Promise<unknown> } }).gk.command('transport.play', { at: { seconds: 0 } }).catch(() => undefined));
    await until('a new engine', async () => [await page.locator('[data-gk="engine"]').getAttribute('data-phase'), await page.locator('[data-gk="engine"]').getAttribute('data-pid')], ([phase, pid]) => phase === 'ready' && pid !== first, 40000);

    // The track is still picked, and its plugin is the one that fell
    const fallen = await until('the card of the fallen plugin', async () => (await cards())[0]!, (card) => card.labs.includes('Stopped working'));
    expect(await head()).toEqual(['Tape', 'audio \u00b7 1 clip']);
    expect(fallen.words).toEqual(['It stopped the engine and is bypassed. Its settings are kept.']);
    expect(fallen.buttons).toEqual(['Try again', 'Open its window (not now)']);
    expect(await shownDevices().first().evaluate((card) => card.classList.contains('is-crashed'))).toBe(true);
    await looksAsKept(page, 'detail-stopped', '.w-detail');

    // The agent panel says it too, in the words of the design, and what the engine did about it stands in the list
    const banner = page.locator('.w-agent > .c-banner');
    await expect(banner.locator('b').textContent()).resolves.toBe('A plugin stopped working');
    await expect(banner.locator('div > span').first().textContent()).resolves.toBe('GK Test Gain on Tape. The engine restarted and your project is as it was. The plugin is bypassed, so Tape sounds different until it is back.');
    await expect(banner.locator('.c-btn').allTextContents()).resolves.toEqual(['Try again', 'Keep it bypassed']);
    const last = page.locator('[data-gk="step"]').last();
    await expect(last.locator('.c-act-what').textContent()).resolves.toBe('You \u00b7 Tape \u00b7 GK Test Gain');
    await expect(last.locator('.c-act-meas').textContent()).resolves.toBe('Bypassed');
    await expect(last.locator('.c-act-reason').textContent()).resolves.toMatch(/^The engine stopped while it was running this plugin\./);
    // "Keep it bypassed" puts the banner away; the card still says what happened
    await banner.locator('.c-btn', { hasText: 'Keep it bypassed' }).click();
    await until('the banner to go', () => banner.count(), (count) => count === 0);
    expect((await cards())[0]!.labs).toContain('Stopped working');

    await detail().locator('.c-btn', { hasText: 'Try again' }).click();
    const again = await until('the plugin switched on again', async () => (await cards())[0]!, (card) => !card.labs.includes('Stopped working') && card.buttons.join() === 'Open its window');
    expect(again.title).toBe('GK Test Gain');
    expect(trackOf(await state(), 'Tape').plugins[0]!.bypass).toBe(false);
    await done(page, 'plugin.bypass', { pluginId: ids.guitarPlugin!, bypass: false });
    // The other tracks are as they were
    await pick('Lead vocal');
    expect((await cards()).map((card) => card.title)).toEqual(['EQ', 'Compressor', 'De-esser', 'Levels']);
  });

  test('a plugin that is not on this computer: the card says "Not installed", and keeps its place', async () => {
    await running.app.close();
    // The same project, opened by an app that has found no plugins
    running = await launch({ project, userData: join(folder, 'other user'), engine: engineProgram! });
    page = running.page;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    expect((await done(page, 'plugin.list')).plugins).toEqual([]);

    await pick('Guitar');
    const shown = await until('the card that says so', cards, (all) => !!all[2]?.labs.includes('Not installed'));
    expect(shown.map((card) => `${card.n} ${card.title}`.trim())).toEqual(['1 EQ', '2 Saturation', '3 GK Test Gain', 'Levels']);
    expect(shown[2]).toMatchObject({ rows: [], words: ['Its settings are kept until it is installed.'], buttons: [] });
    expect(shown[2]!.labs[0]).toMatch(/^VST3 \u00b7 .+/);
    expect(await shownDevices().nth(2).evaluate((card) => card.classList.contains('is-missing'))).toBe(true);
    // The bundled effects beside it are as ever
    expect(shown[1]!.rows).toEqual(['Drive: 9.0 dB', 'Output gain: 0.0 dB', 'Mix: 100 %']);
  }, 120000);
});
