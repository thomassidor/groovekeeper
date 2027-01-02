// The check of M4: a scripted list of commands builds a mix of a made-up song while the window follows. Tracks
// appear, clips land, levels and curves move to their values, and the song goes on playing while it is changed.
// The window is filmed: the film is kept in apps/desktop/out/video/<system>/mix.webm, to be watched.
//
// The script is mix-script.ts. It is sent as the AI will send it, with a reason for each step, through the door
// the app opens for its tests. To watch it at a speed a person can follow, set GK_MIX_PACE to the pause after each
// step in milliseconds (npm run demo:mix does).
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project } from '../../../packages/protocol/src/index.ts';
import { engineProgram } from '../../../packages/protocol/test/find-engine.ts';
import { appFolder, asAi, closeAndKeepVideo, done, launch, looksAsKept, sleep, stillTimes, until, writeTone, type Running } from './in-app.ts';
import { RECORDINGS, SONG, id, mixScript } from './mix-script.ts';

const built = existsSync(join(appFolder, 'dist', 'window', 'index.html'));
const user = { source: 'user' } as const;
const minus = '\u2212';
/** The pause after each step, in milliseconds: long enough that the film of it can be followed. */
const pace = Number(process.env.GK_MIX_PACE ?? 350);
/** How long the window stays open at the end, in seconds, for a person who watches. */
const stay = Number(process.env.GK_MIX_STAY ?? 0);

describe.skipIf(!engineProgram || !built)('the check of M4: a script of commands builds a mix while the window follows', () => {
  let folder: string;
  let running: Running;
  let page: Page;
  let video: string | null = null;

  const state = async (): Promise<Project> => (await done(page, 'project.getState', { detail: 'full' })).project!;
  const trackNames = (): Promise<string[]> => page.locator('.w-tl-rows .c-tr .c-tr-name').allTextContents();
  const detail = () => page.locator('.w-detail');
  const rows = (): Promise<string[]> => detail().locator('.c-kv').evaluateAll((all) => all.map((row) => `${row.children[0]!.textContent}: ${row.children[1]!.textContent}`));
  const cardTitles = (): Promise<string[]> => detail().locator('.dt-body > .c-card .c-card-title').allTextContents();
  const curve = (): Promise<string | null> => detail().locator('.c-graph .g-after').first().getAttribute('d');
  const playhead = async (): Promise<number> => Number(await page.locator('[data-gk="timeline"]').getAttribute('data-playhead-beat'));

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-mix-'));
    const project = join(folder, SONG.name);

    // The empty project with its recordings in it, made by an engine of the test's: bringing a file in names a
    // place on the disk, and that is not for a command from outside the app
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: project, name: SONG.name, bpm: SONG.bpm });
    await client.command('project.setBrief', { meta: user, brief: 'Dry and close, like a small room. The voice in front.' });
    for (const recording of RECORDINGS) {
      const file = join(folder, `${recording.name}.wav`);
      writeTone(file, SONG.bpm, recording.bars, recording.hz);
      await client.command('asset.import', { meta: user, path: file, id: id('ast', recording.name) });
    }
    client.close();
    await own.stop();

    running = await launch({ project, userData: join(folder, 'user'), engine: engineProgram!, video: join(folder, 'video') });
    page = running.page;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    await page.evaluate('document.fonts.ready.then(() => undefined)');
  }, 240000);

  afterAll(async () => {
    if (running) video = await closeAndKeepVideo(running, 'mix');
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    // The film is what a person watches: it has to be there, and not empty
    if (running) expect(video && statSync(video).size).toBeGreaterThan(20_000);
  });

  test('the script runs from an empty project to a mix, and the window shows each step as it lands', async () => {
    const before = await state();
    expect(before.tracks.map((track) => track.kind)).toEqual(['master']);
    expect(before.assets).toHaveLength(RECORDINGS.length);
    await expect(trackNames()).resolves.toEqual(['Master']);
    const master = before.tracks[0]!.id;
    const madeWith = await until('the list of how the project was made', () => page.locator('[data-gk="step"]').count(), (count) => count === 1 + RECORDINGS.length);
    const script = mixScript(master);
    const frame = page.locator('[data-gk="frame"]');

    // Four moments of the way, kept beside the film: stills are quicker to look at than a film
    const stills = join(appFolder, 'out', 'video', process.platform);
    mkdirSync(stills, { recursive: true });
    const moments = new Map<number, string>([[Math.floor(script.length * 0.2), 'mix-1-tracks'], [Math.floor(script.length * 0.5), 'mix-2-clips'], [Math.floor(script.length * 0.75), 'mix-3-voice']]);

    let playing = false;
    let startedAt = 0;
    const whilePlaying: boolean[] = [];
    const curves: Array<string | null> = [];
    const reasons: string[] = [];

    for (const [at, step] of script.entries()) {
      if (moments.has(at)) await page.screenshot({ path: join(stills, `${moments.get(at)}.jpg`), type: 'jpeg', quality: 80 });
      if ('window' in step) {
        if (step.window === 'play') {
          await done(page, 'transport.play', { at: { bar: step.bar } });
          await until('playback to start', () => done(page, 'transport.get'), (transport) => transport.playing);
          playing = true;
          startedAt = await playhead();
        } else if (step.window === 'stop') {
          // It has moved on while the mix was made
          expect(await playhead()).toBeGreaterThan(startedAt);
          await done(page, 'transport.stop');
          playing = false;
        } else {
          await page.locator('.w-tl-rows .c-tr .c-tr-name', { hasText: new RegExp(`^${step.track}$`) }).click();
          await until(`${step.track} to be picked`, () => detail().locator('.dt-title').textContent(), (title) => title === step.track);
        }
      } else {
        const answer = (await asAi(running.app, step.command, step.params as never, step.reason)) as { revision: number };
        if (step.command !== 'history.checkpoint') reasons.push(step.reason);

        // The window follows: it is at the revision the engine answered with
        await until(`the window to show "${step.reason}"`, () => frame.getAttribute('data-revision'), (revision) => Number(revision) >= answer.revision);
        if (step.command === 'track.create') await until('the new track', trackNames, (names) => names.includes(step.params.name as string));
        if (step.command === 'plugin.insert' || step.command === 'plugin.setParameters') {
          // The picked track's card is there, and, for the voice's EQ, its curve has moved
          const pluginId = (step.params.id ?? step.params.pluginId) as string;
          if (pluginId === id('plg', 'vocaleq')) {
            const last = curves.at(-1) ?? null;
            curves.push(await until('the curve to move', curve, (now) => now !== null && now !== last));
          }
        }
        // A change does not stop the song
        if (playing) whilePlaying.push((await done(page, 'transport.get')).playing);
      }
      if (pace) await sleep(pace);
    }

    // ---- what the window shows at the end
    // (As the window shows them: the bus above its tracks, the return by the master)
    await expect(trackNames()).resolves.toEqual(['Drums', 'Kick', 'Snare', 'Bass', 'Guitar', 'Keys', 'Lead vocal', 'Room', 'Master']);
    // The song went on through every change that was made while it played
    expect(whilePlaying.length).toBeGreaterThan(8);
    expect(whilePlaying.every(Boolean)).toBe(true);
    // The curve of the voice's EQ was another after each of its three steps
    expect(new Set(curves).size).toBe(3);
    // The picked track is the voice: its effects in order, and its levels
    await expect(cardTitles()).resolves.toEqual(['Levels', 'Spectrum', 'EQ', 'Compressor']);
    const shown = await rows();
    expect(shown).toEqual(expect.arrayContaining(['High-pass: 90 Hz, 12 dB/oct', `Cut at 3.1 kHz: ${minus}3.0 dB, Q 1.4`, 'High shelf at 9.0 kHz: 2.0 dB, Q 0.71', `Threshold: ${minus}18.0 dB`, 'Ratio: 3 : 1', `Volume: ${minus}5.0 to ${minus}3.0 dB`, `To Room: ${minus}14.0 dB`]));
    // The list of what was done has one item for each step, with the reason that was given, in order
    // (after the items of how the empty project was made: its brief and its recordings)
    const items = (): Promise<Array<{ reason: string | null; state: string | null }>> =>
      page.locator('[data-gk="step"]').evaluateAll((all) => all.map((item) => ({ reason: item.querySelector('.c-act-reason')?.textContent ?? null, state: item.getAttribute('data-state') })));
    const mine = (await until('the list of what was done', items, (all) => all.length === madeWith + reasons.length)).slice(madeWith);
    expect(mine.map((item) => item.reason)).toEqual(reasons);
    expect(mine.every((item) => item.state === 'kept')).toBe(true);

    // ---- and the project in the engine is the mix the script describes
    const project = await state();
    const by = (name: string) => project.tracks.find((track) => track.name === name)!;
    expect(project.sections.map((section) => [section.name, section.startBar, section.lengthBars])).toEqual([['Intro', 1, 4], ['Verse', 5, 8], ['Chorus', 13, 8]]);
    expect(project.tracks.map((track) => [track.name, track.kind, track.clips.length])).toEqual([
      ['Kick', 'audio', 5], ['Snare', 'audio', 4], ['Bass', 'audio', 2], ['Guitar', 'audio', 2], ['Keys', 'audio', 3], ['Lead vocal', 'audio', 4], ['Drums', 'bus', 0], ['Room', 'return', 0], ['Master', 'master', 0],
    ]);
    expect(['Kick', 'Snare', 'Bass', 'Guitar', 'Keys', 'Lead vocal'].map((name) => by(name).volumeDb)).toEqual([-6, -8, -7.5, -11, -13, -5]);
    expect([by('Guitar').pan, by('Keys').pan]).toEqual([-0.35, 0.3]);
    expect([by('Kick').outputTrackId, by('Snare').outputTrackId, by('Bass').outputTrackId]).toEqual([by('Drums').id, by('Drums').id, null]);
    expect(by('Lead vocal').sends).toEqual([{ toTrackId: by('Room').id, levelDb: -14 }]);
    expect(by('Snare').sends).toEqual([{ toTrackId: by('Room').id, levelDb: -18 }]);
    expect(project.tracks.map((track) => track.plugins.map((plugin) => plugin.type))).toEqual([[], [], ['eq'], [], [], ['eq', 'compressor'], ['busCompressor'], ['reverb'], ['limiter']]);
    expect(by('Lead vocal').automation).toHaveLength(1);
    expect(project.checkpoints.map((checkpoint) => checkpoint.name)).toEqual(['First mix']);
    // Twenty bars at 96 bpm
    expect((await done(page, 'transport.get')).lengthSeconds).toBeCloseTo(50, 1);

    // ---- the window as it stands, held against its kept picture: back at the start, so the playhead is in one place
    await done(page, 'transport.seek', { at: { bar: 1 } });
    await until('the playhead at the start', playhead, (beat) => beat === 0);
    // The loudness in the top bar is what was heard on the way, and that depends on how fast the steps came
    await looksAsKept(page, 'mix', '[data-gk="frame"]', async () => stillTimes(page, '.c-act-time'), ['.w-loud']);
    expect(running.pageErrors).toEqual([]);

    if (stay) await sleep(stay * 1000);
  }, 600000);
});
