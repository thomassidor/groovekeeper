// The timeline in the app, with a made-up song of 32 tracks behind it: what it shows, that a click, the wheel and
// the keys do what they should, that solo, mute and "as is" reach the engine, and that it keeps 60 pictures a
// second while it is scrolled and zoomed. Driven through Playwright; the engine runs with "--device clock".
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import tokens from '../../../packages/design/tokens.json' with { type: 'json' };
import { pixelsApart, readPng } from '../../../packages/design/test/png.ts';
import { EngineClient, startEngine, type Commands, type Meta, type Transport } from '../../../packages/protocol/src/index.ts';
import type { Answer, Bridge, FromPage } from '../src/window/bridge.ts';
import { engineProgram } from './find-engine.ts';

const appFolder = resolve(import.meta.dirname, '..');
const electronProgram = (): string => createRequire(import.meta.url)('electron') as unknown as string;
const keptShots = join(appFolder, 'screenshots', process.platform);
const newShots = join(appFolder, 'out', 'shots', process.platform);
const user: Meta = { source: 'user' };
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// ---- the made-up song: 92 bars at 104, eight sections, 26 recordings, four buses, a return and the master
const bpm = 104;
const sections: Array<[name: string, startBar: number, lengthBars: number]> = [
  ['Intro', 1, 8],
  ['Verse 1', 9, 16],
  ['Chorus 1', 25, 8],
  ['Verse 2', 33, 16],
  ['Chorus 2', 49, 8],
  ['Bridge', 57, 8],
  ['Chorus 3', 65, 16],
  ['Outro', 81, 12],
];
const groups: Array<{ bus: string | null; colour: string; shape: 'hits' | 'held' | 'phrases'; names: string[] }> = [
  { bus: 'Drums', colour: '02', shape: 'hits', names: ['Kick', 'Snare', 'Hat', 'Tom', 'Overheads L', 'Overheads R', 'Room', 'Clap'] },
  { bus: null, colour: '05', shape: 'held', names: ['Bass DI', 'Bass amp'] },
  { bus: 'Guitars', colour: '08', shape: 'held', names: ['Guitar L', 'Guitar R', 'Guitar lead', 'Acoustic'] },
  { bus: 'Keys', colour: '10', shape: 'held', names: ['Piano', 'Organ', 'Pad', 'Strings'] },
  { bus: 'Vocals', colour: '11', shape: 'phrases', names: ['Lead vocal', 'Double', 'Harmony 1', 'Harmony 2', 'Ad libs'] },
  { bus: null, colour: '06', shape: 'hits', names: ['Shaker', 'Tambourine', 'Risers'] },
];
const colourOf = (name: string): string => (tokens.color.track as Record<string, { value: string }>)[name]!.value.toLowerCase();
const eightBars = (8 * 4 * 60) / bpm;

// Eight bars of a tone whose level has the shape of an instrument, as a 16-bit WAV. Made up: nothing is recorded.
function writeShape(file: string, shape: 'hits' | 'held' | 'phrases'): void {
  const sampleRate = 48000;
  const frames = Math.round(eightBars * sampleRate);
  const beat = 60 / bpm;
  const data = Buffer.alloc(frames * 4);
  for (let f = 0; f < frames; f++) {
    const t = f / sampleRate;
    let level: number;
    if (shape === 'hits') level = 0.85 * Math.exp(-((t % beat) / beat) * 7) * (Math.floor(t / beat) % 2 ? 0.6 : 1);
    else if (shape === 'held') level = 0.45 + 0.2 * Math.sin(t * 1.7) + 0.1 * Math.sin(t * 9.1);
    else level = (t % (beat * 8)) / (beat * 8) < 0.66 ? 0.5 + 0.25 * Math.sin(t * 5.3) : 0.02;
    const value = Math.round(Math.sin((2 * Math.PI * 220 * f) / sampleRate) * level * Math.min(1, f / 480, (frames - 1 - f) / 480) * 32767);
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

describe.skipIf(!engineProgram)('the timeline, with a song of 32 tracks', () => {
  let folder: string;
  let app: ElectronApplication;
  let page: Page;
  let clips = 0;
  const ids: Record<string, string> = {};
  const pageErrors: string[] = [];

  const canvas = () => page.locator('[data-gk="timeline"]');
  const number = async (name: string): Promise<number> => Number(await canvas().getAttribute(`data-${name}`));
  const header = (name: string) => page.locator('.w-tl-rows .c-tr', { has: page.locator('.c-tr-name', { hasText: new RegExp(`^${name}$`) }) });
  // A row outside the picture cannot be clicked, by a person or by a test, and the list does not scroll by itself:
  // the row is brought in as the keyboard brings it, by the focus on one of its buttons, which is then let go again
  const bringIn = async (name: string): Promise<void> => {
    await header(name).getByRole('button', { name: `Mute ${name}, for listening only` }).focus();
    await page.evaluate('document.activeElement?.blur()');
    await until(`${name} in the picture`, () => header(name).evaluate((element) => {
      const row = element.getBoundingClientRect();
      const list = element.closest('.w-tl-head')!.getBoundingClientRect();
      return row.top >= list.top && row.bottom <= list.bottom;
    }), (inside) => inside);
  };
  const box = async (): Promise<{ x: number; y: number; width: number; height: number }> => (await canvas().boundingBox())!;
  /** The pointer over the track names, where the wheel goes through the tracks. */
  const overNames = async (): Promise<void> => {
    const lanes = await box();
    await page.mouse.move(lanes.x - 80, lanes.y + 300);
  };

  async function until<T>(what: string, read: () => Promise<T>, wanted: (value: T) => boolean, timeout = 15000): Promise<T> {
    const end = Date.now() + timeout;
    let value = await read();
    while (!wanted(value)) {
      if (Date.now() > end) throw new Error(`Waited ${timeout} ms for ${what}. It is still ${JSON.stringify(value)}.`);
      await sleep(40);
      value = await read();
    }
    return value;
  }

  function command<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Answer<Commands[K]['result']>> {
    return page.evaluate(([n, p]) => (globalThis as unknown as { gk: Bridge }).gk.command(n as never, p as never), [name, params ?? {}] as const) as Promise<Answer<Commands[K]['result']>>;
  }

  async function done<K extends keyof Commands>(name: K, params?: FromPage<K>): Promise<Commands[K]['result']> {
    const answer = await command(name, params);
    if (!answer.ok) throw new Error(`${name} was refused: ${answer.refusal.message}`);
    return answer.value;
  }

  const transport = (): Promise<Transport> => done('transport.get');

  async function looksAsKept(name: string, selector: string): Promise<void> {
    await page.mouse.move(0, 0);
    const shot = await page.locator(selector).screenshot({ animations: 'disabled', caret: 'hide' });
    const file = join(keptShots, `${name}.png`);
    const write = (into: string): void => {
      mkdirSync(into, { recursive: true });
      writeFileSync(join(into, `${name}.png`), shot);
    };
    if (process.env.GK_UPDATE_SHOTS === '1') return write(keptShots);
    if (!existsSync(file)) return write(newShots);
    const now = readPng(shot);
    const { count, where } = pixelsApart(now, readPng(readFileSync(file)), 40);
    const same = count <= now.width * now.height * 0.002;
    if (!same) write(newShots);
    expect(same, `${name} no longer looks like its kept picture: ${count} of ${now.width * now.height} pixels differ, ${where}. The new one is in ${newShots}.`).toBe(true);
  }

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-timeline-'));
    const project = join(folder, 'Harbour Lights');
    const own = await startEngine({ program: engineProgram!, device: 'clock' });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: project, name: 'Harbour Lights', bpm });
    for (const [name, startBar, lengthBars] of sections) await client.command('section.create', { meta: user, name, startBar, lengthBars });

    const assets: Record<string, string> = {};
    for (const shape of ['hits', 'held', 'phrases'] as const) {
      const file = join(folder, `${shape}.wav`);
      writeShape(file, shape);
      assets[shape] = (await client.command('asset.import', { meta: user, path: file })).asset.id;
    }

    let n = 0;
    for (const group of groups) {
      const made: string[] = [];
      for (const name of group.names) {
        const { track } = await client.command('track.create', { meta: user, kind: 'audio', name, colour: colourOf(group.colour) });
        ids[name] = track.id;
        made.push(track.id);
        // Each recording plays in most of the sections, in pieces of 8 bars
        const adds: Array<{ command: 'clip.add'; params: Omit<Commands['clip.add']['params'], 'meta'> }> = [];
        for (const [s, [, startBar, lengthBars]] of sections.entries()) {
          if ((n * 7 + s * 3) % 5 === 0) continue;
          for (let bar = 0; bar < lengthBars; bar += 8) {
            const bars = Math.min(8, lengthBars - bar);
            adds.push({ command: 'clip.add', params: { trackId: track.id, assetId: assets[group.shape]!, at: { bar: startBar + bar }, lengthSeconds: (eightBars * bars) / 8, gainDb: -(n % 4) * 2 } });
          }
        }
        await client.command('batch.apply', { meta: user, commands: adds as never });
        clips += adds.length;
        n++;
      }
      if (group.bus) {
        const { track } = await client.command('track.create', { meta: user, kind: 'bus', name: group.bus, colour: colourOf(group.colour) });
        ids[group.bus] = track.id;
        for (const trackId of made) await client.command('track.routeTo', { meta: user, trackId, outputTrackId: track.id });
      }
    }
    ids.Reverb = (await client.command('track.create', { meta: user, kind: 'return', name: 'Reverb' })).track.id;
    await client.command('track.setLocked', { meta: user, trackId: ids['Guitar lead']!, locked: true });
    // The lead vocal's level is ridden: up for the choruses
    const rides = sections.flatMap(([name, startBar, lengthBars]) => {
      const level = name.startsWith('Chorus') ? -3 : name.startsWith('Verse') ? -9 : -14;
      return [
        { beat: (startBar - 1) * 4, value: level },
        { beat: (startBar - 1 + lengthBars / 2) * 4, value: level + 2 },
        { beat: (startBar - 1 + lengthBars) * 4, value: level },
      ];
    });
    await client.command('automation.setPoints', { meta: user, trackId: ids['Lead vocal']!, target: { kind: 'volume' }, points: rides });
    client.close();
    await own.stop();

    app = await electron.launch({
      executablePath: electronProgram(),
      // What the app keeps of its own goes to a folder of the test's, not to the person's
      args: [appFolder, `--user-data-dir=${join(folder, 'user')}`, '--force-device-scale-factor=1', '--disable-lcd-text'],
      env: { ...(process.env as Record<string, string>), GK_ENGINE: engineProgram!, GK_ENGINE_DEVICE: 'clock', GK_OPEN_PROJECT: project },
    });
    page = await app.firstWindow();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') pageErrors.push(message.text());
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await canvas().waitFor({ timeout: 60000 });
    // An outline is asked for when its clip is first painted: the drums' and the held notes' are in view, the
    // voices' rows are further down
    await until('the outlines of what is in view', () => number('outlines'), (count) => count === 2, 30000);
    await page.evaluate('document.fonts.ready.then(() => undefined)');
  }, 240000);

  afterAll(async () => {
    await app?.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('it shows the whole song: every track by name, the lanes beside them, nothing gone wrong', async () => {
    const names = await page.locator('.w-tl-rows .c-tr-name').allTextContents();
    expect(names).toHaveLength(32);
    // A bus stands above the tracks that play into it; the return is at the foot, by the master
    expect(names.slice(0, 10)).toEqual(['Drums', 'Kick', 'Snare', 'Hat', 'Tom', 'Overheads L', 'Overheads R', 'Room', 'Clap', 'Bass DI']);
    expect(names.slice(10, 17)).toEqual(['Bass amp', 'Guitars', 'Guitar L', 'Guitar R', 'Guitar lead', 'Acoustic', 'Keys']);
    // The tracks of a bus are indented under it, and no other
    const indent = (name: string): Promise<number> =>
      page.evaluate(`parseFloat(getComputedStyle([...document.querySelectorAll('.w-tl-rows .c-tr')].find((row) => row.querySelector('.c-tr-name').textContent === ${JSON.stringify(name)})).paddingLeft)`);
    expect(await indent('Kick')).toBeGreaterThan(await indent('Drums'));
    expect([await indent('Bass DI'), await indent('Reverb'), await indent('Master')]).toEqual(Array(3).fill(await indent('Drums')));
    expect(names.slice(-2)).toEqual(['Reverb', 'Master']);
    expect(clips).toBeGreaterThan(200);
    expect(await canvas().getAttribute('aria-label')).toBe('The timeline of Harbour Lights: 32 tracks, 8 sections. Click to move playback, drag to move the picture. With the keys: left and right move it a bar, up and down pick a track, plus and minus zoom, 0 shows the whole song, C writes a note for the AI where playback stands.');

    // The whole song fits the lanes; the picture has their size, pixel for pixel
    const lanes = await box();
    expect([lanes.width, lanes.height]).toEqual([632, 512]);
    expect(await number('px-per-beat')).toBeCloseTo(632 / (92 * 4), 3);
    expect(await canvas().evaluate((element) => [(element as unknown as { width: number }).width, (element as unknown as { height: number }).height])).toEqual([632, 512]);

    // The energy line comes a moment after the song: the mix is measured first. Every bar of it sounds.
    await until('the loudness of every bar', () => number('energy'), (bars) => bars === 92, 60000);
    await looksAsKept('timeline', '.w-tl');
    expect(pageErrors).toEqual([]);
  });

  test('the energy line: how loud each bar is, under the sections, and a section says its loudness where the pointer is', async () => {
    const lanes = await box();
    // Painted in the band, the ruler's lower 24 pixels: in every column there is something lighter than the ground
    const picture = readPng(await canvas().screenshot({ animations: 'disabled' }));
    const lit = (x: number, fromY: number, toY: number): number => {
      let most = 0;
      for (let y = fromY; y < toY; y++) most = Math.max(most, picture.pixels[(y * picture.width + x) * 4]!);
      return most;
    };
    for (const x of [40, 200, 356, 500, 660]) expect(lit(x, 45, 67), `the line at ${x}`).toBeGreaterThan(150);
    // Nobody is changing the song: nothing is dashed behind it
    expect(await canvas().getAttribute('data-energy-before')).toBe('');

    // The pointer over Chorus 1 (bars 25 to 32): in its box, and in the band under it
    const read = (): Promise<string | null> => canvas().getAttribute('data-energy-read');
    const xOfBar = (bar: number): number => lanes.x + ((bar - 0.5) * 632) / 92;
    await page.mouse.move(xOfBar(27), lanes.y + 12);
    const chorus = await until('the chorus says how loud it is', read, (words) => /^\u2212?\d+\.\d LUFS$/.test(words ?? ''));
    await page.mouse.move(xOfBar(30), lanes.y + 60);
    expect(await read()).toBe(chorus);
    // Its words are painted where the number of its bar was: more light there than a "25" makes
    const box25 = async (): Promise<number> => {
      const now = readPng(await canvas().screenshot({ animations: 'disabled' }));
      let light = 0;
      for (let y = 26; y < 40; y++) for (let x = Math.round((24 * 632) / 92) + 2; x < Math.round((32 * 632) / 92) - 2; x++) if (now.pixels[(y * now.width + x) * 4]! > 120) light++;
      return light;
    };
    const withWords = await box25();
    // Off the ruler, on a track: nothing is read out, and the number is back
    await page.mouse.move(xOfBar(27), lanes.y + 120);
    await until('nothing read out', read, (words) => words === '');
    expect(await box25()).toBeLessThan(withWords);
    // Over another section: that one's
    await page.mouse.move(xOfBar(60), lanes.y + 60);
    await until('the bridge says how loud it is', read, (words) => /LUFS$/.test(words ?? ''));
    await page.mouse.move(0, 0);
    await until('the pointer gone: nothing read out', read, (words) => words === '');
    expect(pageErrors).toEqual([]);
  });

  test('a click moves playback there, in the ruler and in the lanes alike; in a lane it also picks that lane\u2019s track', async () => {
    const lanes = await box();
    const picked = (): Promise<string[]> => page.locator('.w-tl-rows .c-tr.is-selected .c-tr-name').allTextContents();
    expect(await picked()).toEqual([]);
    // Bar 25, where Chorus 1 begins, is 24 bars in. 200 pixels down is the fifth lane: 68 of ruler, then 33 a row
    await page.mouse.click(lanes.x + (24 * 632) / 92, lanes.y + 200);
    await until('playback at bar 25', async () => (await transport()).beats, (beats) => Math.abs(beats - 96) < 0.6);
    await until('the top bar', () => page.locator('[data-gk="bar"]').textContent(), (bar) => bar === '25.1' || bar === '24.4');
    expect(Math.abs((await number('playhead-beat')) - (await transport()).beats)).toBeLessThan(0.01);
    const fifth = await page.locator('.w-tl-rows .c-tr .c-tr-name').nth(4).textContent();
    await until('the track of that lane picked', picked, (names) => names.join() === fifth);

    // In the ruler: playback moves, and the track that is picked stays picked
    await page.mouse.click(lanes.x + 316, lanes.y + 10);
    await until('playback in the middle of the song', async () => (await transport()).beats, (beats) => Math.abs(beats - 184) < 0.6);
    expect((await transport()).playing).toBe(false);
    expect(await picked()).toEqual([fifth]);
    // Another lane: that one's track. Escape: none.
    await page.mouse.click(lanes.x + 356, lanes.y + 68 + 10);
    await until('the first track picked', picked, (names) => names.join() === 'Drums');
    await page.keyboard.press('Escape');
    await until('none picked', picked, (names) => names.length === 0);
  });

  test('the playhead is where playback is: a white line down the lanes', async () => {
    // Two pictures with playback at two places: they differ where the playhead is in the one or the other, from
    // the foot of the sections (over the energy line too) to the picture's, and nowhere else
    const shot = async (bar: number): Promise<ReturnType<typeof readPng>> => {
      await done('transport.seek', { at: { bar } });
      await until('the playhead', () => number('playhead-beat'), (beat) => beat === (bar - 1) * 4);
      return readPng(await canvas().screenshot({ animations: 'disabled' }));
    };
    const a = await shot(47);
    const b = await shot(70);
    const differing = new Map<number, number>();
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const at = (y * a.width + x) * 4;
        if (Math.abs(a.pixels[at]! - b.pixels[at]!) + Math.abs(a.pixels[at + 1]! - b.pixels[at + 1]!) + Math.abs(a.pixels[at + 2]! - b.pixels[at + 2]!) > 24) {
          // (from a pixel above the ruler's foot: macOS smooths the top of the playhead's flag into that row)
          expect(y, `a difference at ${x}, ${y}`).toBeGreaterThanOrEqual(43);
          differing.set(x, (differing.get(x) ?? 0) + 1);
        }
      }
    }
    const xA = (46 * 632) / 92;
    const xB = (69 * 632) / 92;
    const columns = [...differing.keys()].sort((p, q) => p - q);
    // Each playhead: a line a pixel wide, and under the ruler its small flag, 10 pixels wide
    for (const x of columns) expect(Math.min(Math.abs(x + 0.5 - xA), Math.abs(x + 0.5 - xB)), `column ${x}`).toBeLessThanOrEqual(5.5);
    for (const x of [xA, xB]) {
      const line = Math.max(differing.get(Math.floor(x)) ?? 0, differing.get(Math.floor(x) - 1) ?? 0, differing.get(Math.round(x)) ?? 0);
      // All the way down, but where the line lies over something as light as itself
      expect(line, `the line at ${x}`).toBeGreaterThan((512 - 44) * 0.8);
    }
  });

  test('the wheel over the names goes through the tracks, and the names go with their rows', async () => {
    const lanes = await box();
    await overNames();
    const first = async (): Promise<number> => (await header('Kick').boundingBox())!.y;
    const before = await first();
    await page.mouse.wheel(0, 99);
    await until('three rows scrolled away', () => number('scroll-y'), (y) => y === 99);
    expect(await first()).toBe(before - 99);

    // 32 rows of 33 pixels under a ruler of 68 (the sections and the energy line), in a picture 512 high: 612
    // pixels to scroll, and no further
    await page.mouse.wheel(0, 5000);
    await until('the last row at the foot', () => number('scroll-y'), (y) => y === 32 * 33 - (512 - 68));
    // The voices have come into view, and with them the outline of their audio
    await until('the third outline', () => number('outlines'), (count) => count === 3);
    expect((await header('Master').boundingBox())!.y + 33).toBe(lanes.y + 512);
    // The corner with the switch stays where it is, over the names that pass under it
    expect((await page.locator('.w-tl-corner').boundingBox())!.y).toBe(lanes.y);
    await page.mouse.wheel(0, -5000);
    await until('back at the top', () => number('scroll-y'), (y) => y === 0);
    expect(await first()).toBe(before);
  });

  test('the wheel over the song zooms about the pointer, as it does with Ctrl anywhere; sideways, or with Shift, it goes through the song', async () => {
    const lanes = await box();
    const fit = await number('px-per-beat');
    const pointer = 500;
    const beatUnder = async (): Promise<number> => (pointer + (await number('scroll-x'))) / (await number('px-per-beat'));
    const before = await beatUnder();

    // The plain wheel over the lanes: in, about the pointer, and the tracks stay where they are
    await page.mouse.move(lanes.x + pointer, lanes.y + 200);
    await page.mouse.wheel(0, -200);
    await until('zoomed in by the wheel alone', () => number('px-per-beat'), (zoom) => zoom > fit * 1.5);
    expect(await number('px-per-beat')).toBeCloseTo(fit * Math.exp(0.5), 2);
    expect(Math.abs((await beatUnder()) - before)).toBeLessThan(1 / (await number('px-per-beat')));
    expect(await number('scroll-y')).toBe(0);
    // Over the ruler too, and out again
    await page.mouse.move(lanes.x + pointer, lanes.y + 20);
    await page.mouse.wheel(0, 200);
    await until('zoomed out again', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit) < 1e-3);
    // With Alt the wheel goes through the tracks over the lanes as well
    await page.mouse.move(lanes.x + pointer, lanes.y + 200);
    await page.keyboard.down('Alt');
    await page.mouse.wheel(0, 66);
    await page.keyboard.up('Alt');
    await until('two rows scrolled away', () => number('scroll-y'), (y) => y === 66);
    await overNames();
    await page.mouse.wheel(0, -66);
    await until('back at the top', () => number('scroll-y'), (y) => y === 0);

    await page.mouse.move(lanes.x + pointer, lanes.y + 200);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -400);
    await page.keyboard.up('Control');
    await until('zoomed in', () => number('px-per-beat'), (zoom) => zoom > fit * 2.5);
    expect(await number('px-per-beat')).toBeCloseTo(fit * Math.exp(1), 2);
    // The beat under the pointer has stayed under it, to the pixel the scroll is rounded to
    expect(Math.abs((await beatUnder()) - before)).toBeLessThan(1 / (await number('px-per-beat')));

    const x = await number('scroll-x');
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, 120);
    await page.keyboard.up('Shift');
    await until('scrolled right', () => number('scroll-x'), (now) => now === x + 120);
    await page.mouse.wheel(-120, 0);
    await until('scrolled back', () => number('scroll-x'), (now) => now === x);

    // No further in than a beat 96 pixels wide, and no further out than the whole song
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -5000);
    await until('all the way in', () => number('px-per-beat'), (zoom) => zoom === 96);
    await looksAsKept('timeline-near', '.w-tl');
    // (the picture was taken with the pointer out of the way)
    await page.mouse.move(lanes.x + pointer, lanes.y + 200);
    await page.mouse.wheel(0, 9000);
    await page.keyboard.up('Control');
    await until('all the way out', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit) < 1e-3);
    expect(await number('scroll-x')).toBe(0);
  });

  test('a drag moves the picture: through the song and through the tracks, and it picks nothing, moves no playback and opens no note', async () => {
    const lanes = await box();
    await canvas().focus();
    await page.keyboard.press('Escape');
    const picked = (): Promise<string[]> => page.locator('.w-tl-rows .c-tr.is-selected .c-tr-name').allTextContents();
    const stood = await number('playhead-beat');
    // Zoomed in, so that there is song to either side
    await page.mouse.move(lanes.x + 300, lanes.y + 200);
    await page.mouse.wheel(0, -400);
    await until('zoomed in', () => number('scroll-x'), (x) => x > 300);
    const [x, y] = [await number('scroll-x'), await number('scroll-y')];

    // To the left and up by 120 and 66 pixels: the picture goes with the pointer, so what is seen is that much later
    // in the song and further down the tracks
    await page.mouse.move(lanes.x + 400, lanes.y + 300);
    await page.mouse.down();
    await page.mouse.move(lanes.x + 340, lanes.y + 270, { steps: 3 });
    expect(await page.evaluate("getComputedStyle(document.querySelector('[data-gk=timeline]')).cursor")).toBe('grabbing');
    await page.mouse.move(lanes.x + 280, lanes.y + 234, { steps: 3 });
    await page.mouse.up();
    await until('the picture moved', async () => [await number('scroll-x'), await number('scroll-y')], ([nowX, nowY]) => nowX === x + 120 && nowY === y + 66);
    expect(await page.evaluate("getComputedStyle(document.querySelector('[data-gk=timeline]')).cursor")).not.toBe('grabbing');
    // It was no click: no track is picked, playback stands where it stood, and there is no note
    expect(await picked()).toEqual([]);
    expect(await number('playhead-beat')).toBe(stood);
    expect(await page.locator('[data-gk="note"]').count()).toBe(0);
    expect(await page.locator('[data-gk="stretch"]').count()).toBe(0);

    // Back, and no further than the song and the tracks go; it may end outside the lanes
    await page.mouse.move(lanes.x + 100, lanes.y + 100);
    await page.mouse.down();
    await page.mouse.move(lanes.x + 700, lanes.y + 400, { steps: 3 });
    await page.mouse.move(lanes.x + 5000, lanes.y + 3000, { steps: 2 });
    await page.mouse.up();
    await until('the start of the song and the first tracks', async () => [await number('scroll-x'), await number('scroll-y')], ([nowX, nowY]) => nowX === 0 && nowY === 0);
    expect(await picked()).toEqual([]);

    // The whole song again
    await canvas().focus();
    await page.keyboard.press('0');
    await until('all the way out', () => number('px-per-beat'), (zoom) => Math.abs(zoom - 632 / (92 * 4)) < 1e-3);
    expect(pageErrors).toEqual([]);
  });

  test('the loop\u2019s ends are moved by a drag in the ruler: each by itself, to whole bars, and no further than the other end', async () => {
    const lanes = await box();
    const perBeat = await number('px-per-beat');
    const xOf = (beat: number): number => lanes.x + beat * perBeat;
    const loop = async (): Promise<[number, number] | null> => {
      const now = (await transport()).loop;
      // (The engine keeps its places to the sample: a bar line can be a hair off)
      return now ? [Math.round(now.fromBeats * 1e3) / 1e3, Math.round(now.toBeats * 1e3) / 1e3] : null;
    };
    const cursor = (): Promise<string> => page.evaluate("getComputedStyle(document.querySelector('[data-gk=timeline]')).cursor");
    await canvas().focus();
    await page.keyboard.press('Escape');
    const stood = await number('playhead-beat');
    // Bars 9 to 24: beats 32 to 96
    await done('transport.setLoop', { loop: { from: { beats: 32 }, to: { beats: 96 } } });
    await until('the loop shown', () => canvas().getAttribute('data-loop'), (shown) => shown === '32 to 96');

    // Over an end, in the ruler, the pointer says it goes sideways; elsewhere it does not
    await page.mouse.move(xOf(96) + 2, lanes.y + 30);
    await until('the pointer over the end', cursor, (now) => now === 'ew-resize');
    await page.mouse.move(xOf(64), lanes.y + 30);
    await until('the pointer off it', cursor, (now) => now !== 'ew-resize');

    // The end, dragged to just short of bar 33's line (beat 128): it goes to that line. Shown while it is dragged,
    // and the engine is told when it is let go
    await page.mouse.move(xOf(96) + 2, lanes.y + 30);
    await page.mouse.down();
    await page.mouse.move(xOf(110), lanes.y + 40, { steps: 3 });
    await page.mouse.move(xOf(127), lanes.y + 200, { steps: 3 });
    await until('the loop shown where it would be', () => canvas().getAttribute('data-loop'), (shown) => shown === '32 to 128');
    expect(await loop()).toEqual([32, 96]);
    await page.mouse.up();
    await until('the loop to end at bar 33', loop, (now) => now?.join() === '32,128');
    // The start, dragged past the end: it stops a bar before it
    await page.mouse.move(xOf(32) - 2, lanes.y + 10);
    await page.mouse.down();
    await page.mouse.move(xOf(200), lanes.y + 10, { steps: 4 });
    await page.mouse.up();
    await until('the loop to be its last bar', loop, (now) => now?.join() === '124,128');
    // And back to the start of the song, where it stops
    await page.mouse.move(xOf(124), lanes.y + 10);
    await page.mouse.down();
    await page.mouse.move(lanes.x - 300, lanes.y + 10, { steps: 4 });
    await page.mouse.up();
    await until('the loop from the start', loop, (now) => now?.join() === '0,128');
    expect(await canvas().getAttribute('data-loop')).toBe('0 to 128');

    // None of it moved playback or the picture, picked a track or opened a note
    expect(await number('playhead-beat')).toBe(stood);
    expect([await number('scroll-x'), await number('scroll-y')]).toEqual([0, 0]);
    expect(await page.locator('.w-tl-rows .c-tr.is-selected').count()).toBe(0);
    expect(await page.locator('[data-gk="note"]').count()).toBe(0);
    await done('transport.setLoop', { loop: null });
    await until('no loop', () => canvas().getAttribute('data-loop'), (shown) => shown === '');
    expect(pageErrors).toEqual([]);
  });

  test('with the timeline in focus the keys move playback by bars and zoom; Space still plays', async () => {
    await done('transport.seek', { at: { bar: 10, beat: 3 } });
    await canvas().focus();
    const beats = async (): Promise<number> => (await transport()).beats;
    await page.keyboard.press('ArrowRight');
    // The engine keeps its place to the sample: a bar line can be a hair off
    const near = (beat: number, wanted: number): boolean => Math.abs(beat - wanted) < 1e-3;
    await until('the next bar', beats, (beat) => near(beat, 40));
    await page.keyboard.press('ArrowRight');
    await until('the bar after', beats, (beat) => near(beat, 44));
    // Two at once: the second goes on from where the first sent it, whether or not the engine has answered
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await until('two bars back', beats, (beat) => near(beat, 36));
    // From a place the engine has settled on, a hair before the bar line: the next bar, not the same one again
    await sleep(400);
    await page.keyboard.press('ArrowRight');
    await until('the next bar from a settled place', beats, (beat) => near(beat, 40));
    await page.keyboard.press('End');
    await until('the end of the song', beats, (beat) => Math.abs(beat - 92 * 4) < 0.01);
    await page.keyboard.press('Home');
    await until('the start', beats, (beat) => beat === 0);

    const fit = await number('px-per-beat');
    await page.keyboard.press('+');
    await until('one step in', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit * 1.25) < 1e-3);
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    await until('out again, and no further than the whole song', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit) < 1e-3);
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await page.keyboard.press('0');
    await until('the whole song', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit) < 1e-3);

    await page.keyboard.press('Space');
    await until('playback', async () => (await transport()).playing, (playing) => playing);
    // Space starts or stops by what the window shows, which comes a moment after the engine: a second press
    // before the window shows playback would ask for it again
    const play = page.getByRole('button', { name: 'Play', exact: true });
    await until('the window to show playback', () => play.getAttribute('aria-pressed'), (pressed) => pressed === 'true');
    await page.keyboard.press('Space');
    await until('it to stop', async () => (await transport()).playing, (playing) => !playing);
    await until('the window to show it stopped', () => play.getAttribute('aria-pressed'), (pressed) => pressed !== 'true');
    await done('transport.seek', { at: { beats: 0 } });

    // The two small buttons in the corner zoom as the keys do. With the whole song shown there is no further out.
    const zoomIn = page.getByRole('button', { name: 'Zoom in +' });
    const zoomOut = page.getByRole('button', { name: 'Zoom out \u2212' });
    expect(await zoomOut.getAttribute('aria-disabled')).toBe('true');
    await zoomIn.click();
    await until('one step in, by the button', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit * 1.25) < 1e-3);
    expect(await zoomOut.getAttribute('aria-disabled')).toBeNull();
    await zoomOut.click();
    await until('out again, by the button', () => number('px-per-beat'), (zoom) => Math.abs(zoom - fit) < 1e-3);
  });

  test('solo and mute are for listening only; "as is" is the project\'s', async () => {
    const solo = header('Snare').getByRole('button', { name: 'Solo Snare, for listening only' });
    const mute = header('Hat').getByRole('button', { name: 'Mute Hat, for listening only' });
    const { summary } = await done('project.getState');

    // A press just beside the small button is still a press on it, not on the row: it takes 24 pixels either way
    const drawn = (await solo.boundingBox())!;
    expect(drawn.width).toBeLessThan(24);
    await page.mouse.click(drawn.x - 2, drawn.y - 2);
    await until('the snare soloed by a near miss', async () => (await transport()).listening, (listening) => listening.solo.join() === ids.Snare);
    await page.mouse.click(drawn.x - 2, drawn.y - 2);
    await until('and let go again', async () => (await transport()).listening, (listening) => listening.solo.length === 0);
    expect(await header('Snare').evaluate((element) => element.classList.contains('is-selected'))).toBe(false);

    await solo.click();
    await until('the snare soloed', async () => (await transport()).listening, (listening) => listening.solo.join() === ids.Snare && listening.mute.length === 0);
    await until('the button down', () => solo.getAttribute('aria-pressed'), (pressed) => pressed === 'true');
    await mute.click();
    await header('Kick').getByRole('button', { name: 'Solo Kick, for listening only' }).click();
    await until('two soloed, one muted', async () => (await transport()).listening, (listening) => listening.solo.length === 2 && listening.mute.join() === ids.Hat);
    expect(await header('Hat').evaluate((element) => element.classList.contains('is-muted'))).toBe(true);
    // Nothing of it is in the project
    expect((await done('project.getState')).summary!.revision).toBe(summary!.revision);

    // Three presses, one right after the other: the buttons show it at once, and the engine gets all three
    await solo.click();
    await header('Kick').getByRole('button', { name: 'Solo Kick, for listening only' }).click();
    await mute.click();
    expect(await solo.getAttribute('aria-pressed')).toBe('false');
    expect(await mute.getAttribute('aria-pressed')).toBe('false');
    await until('all taken back', async () => (await transport()).listening, (listening) => listening.solo.length === 0 && listening.mute.length === 0);

    // "As is": by click and by keyboard, and it is a change to the project
    const lock = header('Bass amp').getByRole('switch');
    expect(await lock.getAttribute('aria-label')).toBe('Leave Bass amp as is');
    // What "as is" means is said when the switch is pointed at
    expect(await lock.getAttribute('title')).toBe('Leave Bass amp as is: the AI does not change it');
    await lock.click();
    await until('the track left as is', async () => (await done('project.getState', { detail: 'full' })).project!.tracks.find((track) => track.id === ids['Bass amp'])!.locked, (locked) => locked);
    await until('the switch on', () => lock.getAttribute('aria-checked'), (on) => on === 'true');
    await lock.focus();
    await page.keyboard.press('Space');
    await until('the switch off', () => lock.getAttribute('aria-checked'), (on) => on === 'false');
    // The one made "as is" ahead shows it. The master has no such switch, and can't be soloed (it is everything):
    // its S is there as drawn, but can't be reached or pressed
    expect(await header('Guitar lead').getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(await header('Master').getByRole('switch').count()).toBe(0);
    const masterSolo = header('Master').getByRole('button', { name: 'The master is everything: it has no solo' });
    expect(await masterSolo.getAttribute('tabindex')).toBeNull();
    // (its M can be pressed; Tab passes it by while another row is the list's stop, see below)
    expect(await header('Master').getByRole('button', { name: 'Mute Master, for listening only' }).getAttribute('tabindex')).toBe('-1');
    // (shown as "not now", and says why)
    expect(await masterSolo.getAttribute('aria-disabled')).toBe('true');
    await bringIn('Master');
    await masterSolo.click({ force: true });
    await sleep(300);
    expect((await transport()).listening).toEqual({ solo: [], mute: [] });
    // Nor did the press pick the master's row
    expect(await header('Master').evaluate((element) => element.classList.contains('is-selected'))).toBe(false);
    expect(await page.locator('[data-gk="refused"]').count()).toBe(0);
  });

  test('a click on a track\'s name picks it, and a second one lets it go; its switches do not pick it', async () => {
    const picked = (name: string): Promise<boolean> => header(name).evaluate((element) => element.classList.contains('is-selected'));
    await bringIn('Bass DI');
    await header('Bass DI').locator('.c-tr-name').click();
    await until('the track picked', () => picked('Bass DI'), (is) => is);
    await bringIn('Piano');
    await header('Piano').locator('.c-tr-name').click();
    await until('another picked instead', async () => [await picked('Bass DI'), await picked('Piano')], ([a, b]) => !a && !!b);
    // To a screen reader a row is one thing with the track's name, and the picked one says that it is
    expect(await page.getByRole('group', { name: 'Tracks' }).getByRole('group', { name: 'Piano', exact: true }).getAttribute('aria-current')).toBe('true');
    expect(await page.getByRole('group', { name: 'Bass DI', exact: true }).getAttribute('aria-current')).toBeNull();
    expect(await page.getByRole('group', { name: 'Master, master', exact: true }).count()).toBe(1);
    await bringIn('Organ');
    await header('Organ').getByRole('button', { name: 'Mute Organ, for listening only' }).click();
    await header('Organ').getByRole('button', { name: 'Mute Organ, for listening only' }).click();
    await bringIn('Piano');
    expect(await picked('Organ')).toBe(false);
    await header('Piano').locator('.c-tr-name').click();
    await until('none picked', () => picked('Piano'), (is) => !is);
  });

  test('Tab stops at one row of the track list, the picked one or else the first; Up and Down go from row to row there', async () => {
    const stops = (): Promise<string[]> =>
      page.locator('.w-tl-rows .c-tr').evaluateAll((rows) => rows.filter((row) => row.querySelector('[tabindex="0"]')).map((row) => row.querySelector('.c-tr-name')!.textContent ?? ''));
    const inFocus = (): Promise<string | null> => page.evaluate<string | null>('document.activeElement?.getAttribute("aria-label") ?? null');
    const names = await page.locator('.w-tl-rows .c-tr .c-tr-name').allTextContents();
    expect(names.at(-1)).toBe('Master');

    // None picked: the first row. With one picked: that one, and no other
    expect(await stops()).toEqual([names[0]]);
    await bringIn('Piano');
    await header('Piano').locator('.c-tr-name').click();
    await until('the picked row to be the stop', stops, (rows) => rows.join() === 'Piano');

    // From a row's mute, Down goes to the mute of the row below and picks that track; Up goes back
    const below = names[names.indexOf('Piano') + 1]!;
    await header('Piano').getByRole('button', { name: 'Mute Piano, for listening only' }).focus();
    await page.keyboard.press('ArrowDown');
    await until('the row below to be picked', stops, (rows) => rows.join() === below);
    expect(await inFocus()).toBe(`Mute ${below}, for listening only`);
    await page.keyboard.press('ArrowUp');
    await until('the row above to be picked again', stops, (rows) => rows.join() === 'Piano');
    expect(await inFocus()).toBe('Mute Piano, for listening only');
    // Nothing was pressed on the way
    expect((await transport()).listening).toEqual({ solo: [], mute: [] });

    // The master has no switch: from the switch of the row above it, Down lands on the nearest it has. At the
    // last row, Down stays
    const last = names.at(-2)!;
    await header('Piano').getByRole('switch').focus();
    for (let row = names.indexOf('Piano'); row < names.length - 2; row++) await page.keyboard.press('ArrowDown');
    await until('the last row before the master to be picked', stops, (rows) => rows.join() === last);
    expect(await inFocus()).toBe(`Leave ${last} as is`);
    await page.keyboard.press('ArrowDown');
    await until('the master to be picked', stops, (rows) => rows.join() === 'Master');
    expect(await inFocus()).toBe('Mute Master, for listening only');
    await page.keyboard.press('ArrowDown');
    expect(await inFocus()).toBe('Mute Master, for listening only');

    // The keys took the picture along, by the app's own scrolling. The browser has not scrolled the column of
    // names, and cannot: the names stand beside their lanes
    expect(await page.locator('.w-tl-head').evaluate((element) => element.scrollTop)).toBe(0);
    expect(await page.locator('.w-tl-head').evaluate((element) => { element.scrollTop = 40; return element.scrollTop; })).toBe(0);
    expect(await number('scroll-y')).toBeGreaterThan(0);

    // As it was: none picked
    await canvas().focus();
    await page.keyboard.press('Escape');
    await until('none picked', stops, (rows) => rows.join() === names[0]);
    expect(pageErrors).toEqual([]);
  });

  test('with the timeline in focus, Up and Down pick the track above or below and bring it into the picture; Escape picks none', async () => {
    const pickedName = async (): Promise<string | null> => {
      const one = page.locator('.w-tl-rows .c-tr.is-selected .c-tr-name');
      return (await one.count()) ? one.textContent() : null;
    };
    const inView = async (name: string): Promise<boolean> => {
      const [row, lanes] = [(await header(name).boundingBox())!, await box()];
      return row.y >= lanes.y + 68 - 0.5 && row.y + row.height <= lanes.y + lanes.height + 0.5;
    };
    await overNames();
    await page.mouse.wheel(0, -5000);
    await until('the first tracks in view', () => number('scroll-y'), (y) => y === 0);
    await canvas().focus();
    expect(await pickedName()).toBeNull();

    // Down, with none picked: the first. Then on, past the foot of what is in view
    await page.keyboard.press('ArrowDown');
    await until('the first track picked', pickedName, (name) => name === 'Drums');
    for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowDown');
    await until('the sixteenth track picked', pickedName, (name) => name === 'Acoustic');
    // Sixteen rows of 33 pixels, in lanes that are 444 pixels high under the ruler
    await until('it brought into view', () => number('scroll-y'), (y) => y === 16 * 33 - 444);
    expect(await inView('Acoustic')).toBe(true);

    // Up again, to the first and no further
    for (let i = 0; i < 17; i++) await page.keyboard.press('ArrowUp');
    await until('the first track again', pickedName, (name) => name === 'Drums');
    await until('and in view', () => number('scroll-y'), (y) => y === 0);

    await page.keyboard.press('Escape');
    await until('none picked', pickedName, (name) => name === null);
    // Up, with none picked: the last
    await page.keyboard.press('ArrowUp');
    await until('the last track picked', pickedName, (name) => name === 'Master');
    expect(await inView('Master')).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await pickedName()).toBe('Master');

    await page.keyboard.press('Escape');
    await overNames();
    await page.mouse.wheel(0, -5000);
    await until('the first tracks in view again', () => number('scroll-y'), (y) => y === 0);
  });

  test('while it plays the playhead moves with every picture, and takes the picture along when it leaves it', async () => {
    // Zoomed in, a little before the right edge of what is in view
    await canvas().focus();
    for (let i = 0; i < 12; i++) await page.keyboard.press('+');
    const zoom = await until('zoomed in', () => number('px-per-beat'), (value) => value > 20);
    const at = (await number('scroll-x')) / zoom + 690 / zoom;
    await done('transport.seek', { at: { beats: at } });
    const scrolled = await number('scroll-x');
    await done('transport.play');
    // Every picture has the playhead a little further: the engine tells 20 times a second, the window goes on between
    const places = (await page.evaluate(`(async () => {
      const canvas = document.querySelector('[data-gk="timeline"]');
      const seen = [];
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        seen.push(Number(canvas.getAttribute('data-playhead-beat')));
      }
      return seen;
    })()`)) as number[];
    // (a build machine has other work beside this, and may show fewer pictures than it was asked for)
    expect(new Set(places).size).toBeGreaterThan(process.env.CI ? 20 : 35);
    for (let i = 1; i < places.length; i++) expect(places[i]! - places[i - 1]!, `picture ${i}`).toBeGreaterThanOrEqual(-0.2);
    await until('the picture to go along', () => number('scroll-x'), (x) => x > scrolled + 300);
    await done('transport.stop');
    await done('transport.seek', { at: { beats: 0 } });
    await page.keyboard.press('0');
    await until('the whole song', () => number('scroll-x'), (x) => x === 0);
    expect(pageErrors).toEqual([]);
  });

  test('the rows are made taller and lower, or all fitted in the panel, and the names stay beside their rows', async () => {
    const tools = page.getByRole('group', { name: 'Track height' });
    const tall = async (): Promise<number> => Math.round((await header('Kick').boundingBox())!.height);
    const own = await tall();
    await tools.getByRole('button', { name: 'Taller rows' }).click();
    const taller = await until('taller rows', tall, (height) => height > own);
    // The lanes are as tall as the names: the second track's waveform begins where its name does
    const second = (await header('Snare').boundingBox())!.y - (await header('Kick').boundingBox())!.y;
    expect(second).toBe(taller);
    await looksAsKept('timeline-tall', '.w-tl');

    // All 32 in the panel would be lower than a row can be: the lowest there is, and the button says it is on
    const fit = tools.getByRole('button', { name: 'All tracks fill the panel' });
    await fit.click();
    await until('the lowest rows', tall, (height) => height === 24);
    expect(await fit.getAttribute('aria-pressed')).toBe('true');
    expect(await tools.getByRole('button', { name: 'Lower rows' }).isDisabled()).toBe(true);
    // It is kept for the next time the window opens
    expect(await page.evaluate('localStorage.getItem("gk.rows")')).toBe('"fit"');

    // And back, a step at a time
    while ((await tall()) < own) await tools.getByRole('button', { name: 'Taller rows' }).click();
    expect(await tall()).toBe(own);
    expect(await fit.getAttribute('aria-pressed')).toBe('false');
    expect(pageErrors).toEqual([]);
  });

  test('a track is given another name where its name stands: a double click, the name, Enter; Escape leaves it', async () => {
    await overNames();
    await page.mouse.wheel(0, -4000);
    await header('Snare').locator('.c-tr-name').dblclick();
    const field = page.getByRole('textbox', { name: 'The name of Snare' });
    expect(await field.inputValue()).toBe('Snare');
    // The keys are the field's own: Space is a space in the name, not playback
    await field.fill('Snare top');
    await field.press('Space');
    expect((await transport()).playing).toBe(false);
    await field.press('Enter');
    await until('the name in the project', async () => (await done('project.getState', { detail: 'full' })).project!.tracks[1]!.name, (name) => name === 'Snare top');
    await header('Snare top').waitFor();
    // It is a change like any other: undone with the rest
    await done('history.undo');
    await header('Snare').waitFor();

    await header('Snare').locator('.c-tr-name').dblclick();
    await page.getByRole('textbox', { name: 'The name of Snare' }).fill('Something else');
    await page.keyboard.press('Escape');
    await header('Snare').waitFor();
    expect((await done('project.getState', { detail: 'full' })).project!.tracks[1]!.name).toBe('Snare');
    // The master keeps its name
    expect(await page.locator('.w-tl-rows .c-tr-name', { hasText: /^Master$/ }).getAttribute('title')).toBe('Master');
    // (The two clicks of a double click pick the row and let it go again)
    await header('Snare').locator('.c-tr-name').click();
    await until('the row picked', () => header('Snare').evaluate((element) => element.classList.contains('is-selected')), (picked) => picked);
    await header('Snare').locator('.c-tr-name').click();
    expect(pageErrors).toEqual([]);
  });

  test('a note for the AI is written at a place: a right click there, or C at the playhead, and it says which bar and track', async () => {
    const at = await box();
    const perBeat = await number('px-per-beat');
    // Bar 9 begins 32 beats in; the row is the kick's, beside its name
    const kick = (await header('Kick').boundingBox())!;
    await page.mouse.click(at.x + 32.5 * perBeat, kick.y + kick.height / 2, { button: 'right' });
    const note = page.locator('[data-gk="note"]');
    await note.waitFor();
    expect(await note.locator('[data-gk="note-place"]').textContent()).toMatch(/^Note for the AI \u00b7 bar 9 \(0:\d\d, [^)]+\), on "Kick"$/);
    // The AI has not been started here, and there is no field of its to put the note in: said, not left to be found out
    expect(await note.locator('[data-gk="note-waits"]').textContent()).toBe('The AI has not been started. The note is kept, and stands in its field once it has.');
    const add = note.getByRole('button', { name: /^Puts the note in the field/ });
    expect(await add.textContent()).toBe('Add');
    expect(await add.isDisabled()).toBe(true);
    await looksAsKept('timeline-note', '.w-tl');
    // Escape: no note
    await page.keyboard.press('Escape');
    expect(await note.count()).toBe(0);

    // On the energy line, in the ruler, it is a place in the song, on no track
    await page.mouse.click(at.x + 32.5 * perBeat, at.y + 60, { button: 'right' });
    expect(await note.locator('[data-gk="note-place"]').textContent()).toMatch(/^Note for the AI \u00b7 bar 9 \(0:\d\d, [^)]+\)$/);
    await page.keyboard.press('Escape');

    // C, with the timeline in focus: where playback stands, on the picked track
    await done('transport.seek', { at: { beats: 64 } });
    await until('playback there', () => number('playhead-beat'), (beat) => beat === 64);
    await canvas().focus();
    await page.keyboard.press('c');
    expect(await note.locator('[data-gk="note-place"]').textContent()).toMatch(/^Note for the AI \u00b7 bar 17 \(/);
    await page.keyboard.type('too busy here');
    expect(await add.isDisabled()).toBe(false);
    await page.keyboard.press('Enter');
    expect(await note.count()).toBe(0);
    // Nothing of it is in the project, and playback did not move by the letters
    expect((await transport()).playing).toBe(false);
    await done('transport.seek', { at: { beats: 0 } });
    expect(pageErrors).toEqual([]);
  });

  test('every track row shows the level the track is set to: a mark on a line and the number, which follow a change and a volume curve', async () => {
    const level = header('Kick').locator('.c-tr-lvl');
    const read = (): Promise<string | null> => level.locator('.num').textContent();
    const mark = (): Promise<string> => level.locator('.c-tr-lvl-mark').evaluate((one) => (one as unknown as { style: { left: string } }).style.left);
    const db = (await done('project.getState', { detail: 'full' })).project!.tracks.find((track) => track.id === ids['Kick'])!.volumeDb;
    const text = (value: number): string => `${value < -0.04 ? '\u2212' : value > 0.04 ? '+' : ''}${Math.abs(value).toFixed(1)}`;
    expect(await read()).toBe(text(db));
    expect(await level.getAttribute('title')).toBe(`Level ${text(db)} dB`);
    // Every row has one, the master too, between the name and the S
    expect(await page.locator('.w-tl-rows .c-tr .c-tr-lvl').count()).toBe(await page.locator('.w-tl-rows .c-tr').count());
    // It is watched, not moved: the mark is a tick two pixels wide, and a press on it is a press on the row
    expect((await level.locator('.c-tr-lvl-mark').boundingBox())!.width).toBe(2);
    // In the smallest window there is no room for the pan
    expect(await header('Kick').locator('.c-tr-pan').isVisible()).toBe(false);

    // A change of the level, as the AI makes it, moves the mark
    await done('track.setVolume', { trackId: ids['Kick']!, volumeDb: -12 });
    await until('the new level on the row', read, (now) => now === '\u221212.0');
    expect(await mark()).toBe('52.9%');
    await done('track.setVolume', { trackId: ids['Kick']!, volumeDb: 0 });
    await until('0 dB on the row', read, (now) => now === '0.0');
    expect(await mark()).toBe('82.6%');

    // With a volume curve the mark is where the curve is at the place playback stands
    await done('automation.setPoints', { trackId: ids['Kick']!, target: { kind: 'volume' }, points: [{ beat: 0, value: -20 }, { beat: 64, value: 0 }] });
    await until('the curve at the start', read, (now) => now === '\u221220.0');
    await done('transport.seek', { at: { beats: 32 } });
    await until('the curve half way', read, (now) => now === '\u221210.0');
    await done('transport.seek', { at: { beats: 0 } });
    await done('automation.clear', { trackId: ids['Kick']!, target: { kind: 'volume' } });
    await done('track.setVolume', { trackId: ids['Kick']!, volumeDb: db });
    await until('the level as it was', read, (now) => now === text(db));
    expect(pageErrors).toEqual([]);
  });

  test('a note can cover a stretch: a drag across a lane picks bars of that track, a right click on a section\u2019s name the whole section', async () => {
    const at = await box();
    const perBeat = await number('px-per-beat');
    const note = page.locator('[data-gk="note"]');
    const place = (): Promise<string | null> => note.locator('[data-gk="note-place"]').textContent();
    const stretch = page.locator('[data-gk="stretch"]');
    await canvas().focus();
    await page.keyboard.press('Escape');
    const stood = await number('playhead-beat');

    // With no track picked, a section's name is that section of the whole song: bar 9 is where Verse 1 begins
    await page.mouse.click(at.x + 34 * perBeat, at.y + 8, { button: 'right' });
    await note.waitFor();
    expect(await place()).toMatch(/^Note for the AI \u00b7 in Verse 1 \(bars 9 to \d+\)$/);
    const verse = (await stretch.getAttribute('data-bars'))!;
    expect(verse).toMatch(/^9 to \d+$/);
    // The band over it is as wide as the section, and as high as the picture
    const all = (await stretch.boundingBox())!;
    expect(all.x).toBeCloseTo(at.x + 32 * perBeat, 0);
    expect(all.height).toBeGreaterThan(at.height - 2);
    await page.keyboard.press('Escape');
    expect(await stretch.count()).toBe(0);

    // A drag across the kick's lane, from inside bar 9 to inside bar 12, in note mode: those four bars of the kick
    const kick = (await header('Kick').boundingBox())!;
    const y = kick.y + kick.height / 2;
    const noteMode = page.getByRole('group', { name: 'Note for the AI' }).getByRole('button');
    const noting = (): Promise<boolean> => page.locator('.lanes').evaluate((lanes) => lanes.classList.contains('is-noting'));
    expect([await noteMode.getAttribute('aria-pressed'), await noting()]).toEqual(['false', false]);
    await noteMode.click();
    expect([await noteMode.getAttribute('aria-pressed'), await noting()]).toEqual(['true', true]);
    expect(await page.evaluate("getComputedStyle(document.querySelector('[data-gk=timeline]')).cursor")).toBe('crosshair');
    await page.mouse.move(at.x + 34 * perBeat, y);
    await page.mouse.down();
    await page.mouse.move(at.x + 41 * perBeat, y, { steps: 4 });
    // While it is dragged the band shows what it covers so far, and there is no note yet
    expect(await stretch.getAttribute('data-bars')).toBe('9 to 11');
    expect(await note.count()).toBe(0);
    await page.mouse.move(at.x + 46 * perBeat, y, { steps: 4 });
    await page.mouse.up();
    await note.waitFor();
    expect(await place()).toBe('Note for the AI \u00b7 on "Kick", bars 9 to 12 (Verse 1)');
    expect(await stretch.getAttribute('data-bars')).toBe('9 to 12');
    // The place is said: note mode is over
    expect([await noteMode.getAttribute('aria-pressed'), await noting()]).toEqual(['false', false]);
    const band = (await stretch.boundingBox())!;
    expect(band.x).toBeCloseTo(at.x + 32 * perBeat, 0);
    expect(band.width).toBeCloseTo(16 * perBeat, 0);
    expect(band.y).toBeCloseTo(kick.y, 0);
    expect(band.height).toBeCloseTo(kick.height, 0);
    // The drag picked the track and did not move playback, as a click would have
    await until('the kick to be picked', () => header('Kick').evaluate((row) => row.classList.contains('is-selected')), (is) => is);
    expect(await number('playhead-beat')).toBe(stood);
    await looksAsKept('timeline-note-stretch', '.w-tl');
    await page.keyboard.type('less busy');
    await page.keyboard.press('Enter');
    expect(await note.count()).toBe(0);
    expect(await stretch.count()).toBe(0);

    // With the kick picked, a section's name is that section of the kick
    await page.mouse.click(at.x + 34 * perBeat, at.y + 8, { button: 'right' });
    expect(await place()).toBe(`Note for the AI \u00b7 on "Kick", in Verse 1 (bars ${verse})`);
    await page.keyboard.press('Escape');
    // In note mode a click says the place: a bar of that track. Playback stays where it is
    await noteMode.click();
    await page.mouse.click(at.x + 34 * perBeat, y);
    await note.waitFor();
    expect(await place()).toMatch(/^Note for the AI \u00b7 bar 9 \(0:\d\d, [^)]+\), on "Kick"$/);
    expect(await number('playhead-beat')).toBe(stood);
    await page.keyboard.press('Escape');
    expect(await noting()).toBe(false);
    // Escape leaves note mode with no note, and picks nothing off
    await noteMode.click();
    await canvas().focus();
    await page.keyboard.press('Escape');
    expect([await noting(), await note.count()]).toEqual([false, 0]);
    await until('the kick still picked', () => header('Kick').evaluate((row) => row.classList.contains('is-selected')), (is) => is);

    // A drag of a few pixels is a click: playback goes there, and there is no note
    await page.mouse.move(at.x + 64 * perBeat, y);
    await page.mouse.down();
    await page.mouse.move(at.x + 64 * perBeat + 3, y);
    await page.mouse.up();
    // (Three pixels are more than a beat at this zoom)
    await until('playback where it was clicked', () => number('playhead-beat'), (beat) => Math.abs(beat - 64) < 2);
    expect(await note.count()).toBe(0);
    await done('transport.seek', { at: { beats: 0 } });
    await canvas().focus();
    await page.keyboard.press('Escape');
    expect(pageErrors).toEqual([]);
  });

  test('60 pictures a second while the 32 tracks are scrolled and zoomed, measured', async () => {
    const measured = (await page.evaluate(`(async () => {
      const canvas = document.querySelector('[data-gk="timeline"]');
      const rect = canvas.getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: rect.left + 300, clientY: rect.top + 200 };
      const turns = [
        { deltaY: -36, ctrlKey: true },
        { deltaX: 70, deltaY: 9 },
        { deltaY: 36, ctrlKey: true },
        { deltaX: -70, deltaY: -9 },
      ];
      await new Promise(requestAnimationFrame);
      const frames = [];
      const paints = [];
      const before = window.gkPainting.count;
      let last = await new Promise(requestAnimationFrame);
      for (let i = 0; i < 360; i++) {
        canvas.dispatchEvent(new WheelEvent('wheel', { ...at, ...turns[Math.floor(i / 45) % 4] }));
        const now = await new Promise(requestAnimationFrame);
        frames.push(now - last);
        paints.push(window.gkPainting.lastMs);
        last = now;
      }
      return { frames, paints, painted: window.gkPainting.count - before };
    })()`)) as { frames: number[]; paints: number[]; painted: number };

    const sorted = (values: number[]): number[] => [...values].sort((a, b) => a - b);
    const middle = (values: number[]): number => sorted(values)[Math.floor(values.length / 2)]!;
    const high = (values: number[], part: number): number => sorted(values)[Math.floor(values.length * part)]!;
    const frame = middle(measured.frames);
    const late = measured.frames.filter((ms) => ms > frame * 1.5).length;
    const report = `${measured.painted} pictures in ${measured.frames.length} frames; a frame every ${frame.toFixed(2)} ms (${(1000 / frame).toFixed(1)} a second), 95 of 100 within ${high(measured.frames, 0.95).toFixed(2)} ms, ${late} late; painting one takes ${middle(measured.paints).toFixed(2)} ms, 95 of 100 within ${high(measured.paints, 0.95).toFixed(2)} ms, at most ${Math.max(...measured.paints).toFixed(2)} ms`;
    mkdirSync(join(appFolder, 'out'), { recursive: true });
    writeFileSync(join(appFolder, 'out', `timeline-frames-${process.platform}.txt`), `${report}\n`);
    console.log(report);

    // Painting leaves most of a frame's 16.7 ms free
    expect(middle(measured.paints)).toBeLessThan(8);
    // A build machine has no graphics card and other work beside this: that every frame gets its picture, and
    // the rate, are held where a person looks
    expect(measured.painted).toBeGreaterThanOrEqual(process.env.CI ? measured.frames.length * 0.8 : measured.frames.length - 2);
    if (!process.env.CI) {
      expect(frame).toBeLessThan(17.5);
      expect(late).toBeLessThanOrEqual(measured.frames.length * 0.05);
    }
  });
});
