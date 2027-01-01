// The way into a project and out of it, in the real window with the real engine: a made-up folder of recordings
// and a made-up Ableton project, each through its pages to a project that plays; the import report; the export;
// and the list of projects that were open. The system's dialog for a folder is answered by the test.
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { bursts, writeWav } from '../../../packages/ableton-import/test/audio.ts';
import { audioClip, liveSet, mainTrack, midiClip, track } from '../../../packages/ableton-import/test/made-up.ts';
import { engineProgram } from '../../../packages/protocol/test/find-engine.ts';
import { appFolder, done, launch, looksAsKept, menu, pickNext, stillPaths, stillTimes, until, writeTone, type Running } from './in-app.ts';
import type { FlowView, Screen } from '../src/flow-view.ts';

const built = existsSync(join(appFolder, 'dist', 'window', 'index.html'));

describe.skipIf(!engineProgram || !built)('open, import, import report and export, in the window', () => {
  let folder: string;
  let running: Running;

  const at = (name: string) => running.page.locator(`[data-gk="page"][data-at="${name}"]`);
  const shown = async (name: string): Promise<void> => {
    await at(name).waitFor({ timeout: 30000 });
  };
  const frame = () => running.page.locator('[data-gk="frame"]');
  const button = (name: string) => running.page.getByRole('button', { name, exact: true });
  const trackNames = (): Promise<string[]> => running.page.locator('.w-tl-rows .c-tr .c-tr-name').allTextContents();
  // The pictures show the same made-up places whatever the test's folder is called this time
  const still = async (): Promise<void> => {
    await stillPaths(running.page, folder, 'D:\\Music');
    await stillTimes(running.page, '[data-gk="recent"] .c-table-row .num');
  };
  // It plays: the position moves, as heard through the clock that stands in for a sound card
  const plays = async (): Promise<void> => {
    await done(running.page, 'transport.play', { at: { seconds: 0 } });
    const moved = await until('playback to move', () => done(running.page, 'transport.get'), (transport) => transport.playing && transport.seconds > 0.15);
    expect(moved.lengthSeconds).toBeGreaterThan(1);
    await done(running.page, 'transport.stop');
  };

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-open-'));

    // A folder of recordings of a made-up song
    const put = (path: string, bars: number, hz: number): void => {
      mkdirSync(dirname(join(folder, 'Tin Roof', path)), { recursive: true });
      writeTone(join(folder, 'Tin Roof', path), 96, bars, hz);
    };
    put('drums/take 1/kick.wav', 4, 55);
    put('drums/take 1/snare.wav', 4, 180);
    put('drums/take 2/kick.wav', 4, 55);
    put('drums/take 2/snare.wav', 4, 180);
    put('bass.wav', 8, 73);
    put('guitar L.wav', 8, 196);
    put('lead vox_01.wav', 6, 330);
    put('lead vox_02.wav', 6, 330);
    put('Audio 14.wav', 2, 440);
    writeFileSync(join(folder, 'Tin Roof', 'lyrics.txt'), 'made up');

    // An Ableton project of another made-up song
    const live = join(folder, 'Paper Kite Project');
    writeWav(join(live, 'Samples', 'clicks.wav'), bursts(4, [0.5]));
    writeWav(join(live, 'Samples', 'strum.wav'), bursts(4, [1, 2]));
    const sample = (name: string): { type: number; relative: string } => ({ type: 3, relative: `Samples/${name}.wav` });
    const xml = liveSet({
      tracks: [
        track({ id: 41, name: 'Clicks', arrangement: [audioClip({ name: 'one', start: 4, end: 8, loop: { start: 0.25, end: 2.25 }, frames: 192000, sample: sample('clicks') })] }),
        track({ id: 42, name: 'Strum', arrangement: [audioClip({ name: 'two', start: 0, end: 4, loop: { start: 0, end: 2 }, frames: 192000, sample: sample('strum') })] }),
        track({ id: 44, name: 'Whistle', arrangement: [audioClip({ name: 'four', start: 0, end: 4, loop: { start: 0, end: 2 }, sample: sample('whistle take 3') })] }),
        track({ element: 'MidiTrack', id: 46, name: 'Keys', arrangement: [midiClip(0)] }),
        track({ element: 'MidiTrack', id: 48, name: 'Shaker', arrangement: [midiClip(0)] }),
        track({ element: 'ReturnTrack', id: 47, name: 'Echo' }),
      ],
      main: mainTrack({ tempo: 100 }),
      locators: [{ name: 'Intro', time: 0 }, { name: 'Drop', time: 16 }],
    });
    writeFileSync(join(live, 'Paper Kite.als'), gzipSync(xml));
    writeFileSync(join(live, 'Paper Kite demo.als'), gzipSync(xml));
    utimesSync(join(live, 'Paper Kite demo.als'), new Date('2026-01-01'), new Date('2026-01-01'));
    writeWav(join(folder, 'Paper Kite stems', 'Paper Kite Keys.wav'), bursts(6, [1]));
    mkdirSync(join(folder, 'Bounces'));

    running = await launch({ userData: join(folder, 'user'), projects: join(folder, 'projects'), engine: engineProgram! });
  }, 60000);

  afterAll(async () => {
    await running?.app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  test('without a project the app starts on the welcome page', async () => {
    await shown('welcome');
    await until('the engine', () => running.page.evaluate(() => (globalThis as unknown as { gk: { engineState(): Promise<{ phase: string }> } }).gk.engineState()), (state) => state.phase === 'ready', 30000);
    await expect(running.page.locator('.w-h1').textContent()).resolves.toBe('Start a song');
    await expect(running.page.locator('[data-gk="recent"]').textContent()).resolves.toContain('The projects you have had open are listed here.');
    await expect(frame().count()).resolves.toBe(0);
    await looksAsKept(running.page, 'welcome', '[data-gk="page"]');

    // A dialog that is closed without picking leaves the page as it is
    await pickNext(running.app, null);
    await running.page.getByText('Start from audio files').click();
    await pickNext(running.app, join(folder, 'Bounces'));
    await running.page.getByText('Start from audio files').click();
    await running.page.locator('[data-gk="problem"]').waitFor();
    await expect(running.page.locator('[data-gk="problem"]').textContent()).resolves.toContain('No audio files were found in "Bounces".');
    await running.page.getByRole('link', { name: 'Close' }).click();
    await running.page.locator('[data-gk="problem"]').waitFor({ state: 'detached' });
    await shown('welcome');
  }, 60000);

  test('a folder of recordings: checked in the table, imported, reported, and a project that plays', async () => {
    const { page, app } = running;
    await pickNext(app, join(folder, 'Tin Roof'));
    await page.getByText('Start from audio files').click();
    await shown('files');

    const rows = page.locator('.c-table-row');
    await expect(rows.count()).resolves.toBe(6);
    await expect(rows.locator('b').allTextContents()).resolves.toEqual(['Audio', 'bass', 'kick', 'snare', 'guitar', 'lead vox']);
    await expect(page.locator('.c-tag.is-warn').allTextContents()).resolves.toEqual(['Unclear name', '1 part needs a role']);
    // Not before every part has a role
    await expect(button('Import').getAttribute('aria-disabled')).resolves.toBe('true');
    await looksAsKept(page, 'check', '[data-gk="page"]', still);

    await page.locator('select[data-gk="role"]').first().selectOption('keys');
    await until('the role', () => page.locator('.c-tag.is-warn').count(), (count) => count === 0);
    await page.locator('.w-side input').fill('96');
    await until('the import to be offered', () => button('Import').getAttribute('aria-disabled'), (disabled) => disabled !== 'true');
    await button('Import').click();

    await shown('report');
    await expect(page.locator('.w-h1').textContent()).resolves.toBe('Import report');
    const lists = page.locator('.w-rep');
    await expect(lists.nth(0).textContent()).resolves.toContain('6 parts');
    await expect(lists.nth(2).textContent()).resolves.toContain('lyrics.txt');
    await looksAsKept(page, 'report-files', '[data-gk="page"]', still);

    await button('Open the project').click();
    await frame().waitFor();
    await expect(page.locator('.w-proj').textContent()).resolves.toBe('Tin Roof');
    await until('the tracks', trackNames, (names) => names.length === 7);
    await expect(trackNames()).resolves.toEqual(['Audio', 'bass', 'kick', 'snare', 'guitar', 'lead vox', 'Master']);
    const { project } = await done(page, 'project.getState', { detail: 'full' });
    expect(project!.tempoMap[0]!.bpm).toBe(96);
    expect(project!.parts.find((part) => part.name === 'Audio')!.role).toBe('keys');
    expect(existsSync(join(folder, 'projects', 'Tin Roof', 'project.json'))).toBe(true);
    await plays();
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  test('the import report can be read again, from the menu', async () => {
    await menu(running.app, 'report');
    await shown('report');
    await expect(running.page.locator('.w-headrow .mut').textContent()).resolves.toBe('Tin Roof \u00b7 Made from audio files');
    await button('Back to the project').click();
    await frame().waitFor();
  }, 60000);

  test('export: the whole mix as a WAV file in a folder that was picked', async () => {
    const { page, app } = running;
    await menu(app, 'export');
    await shown('export');
    await expect(page.locator('.c-table-row').textContent()).resolves.toContain('Tin Roof - master.wav');
    await expect(page.locator('.c-table-row').textContent()).resolves.toContain('0:20'); // eight bars at 96 bpm
    await looksAsKept(page, 'export', '[data-gk="page"]', still);

    await pickNext(app, join(folder, 'Bounces'));
    await button('Browse').click();
    await until('the folder', () => page.locator('.w-form .c-in').textContent(), (text) => (text ?? '').includes('Bounces'));
    await page.getByRole('radio', { name: '16 bit' }).click();
    await until('the size', () => page.locator('.w-foot .mut').textContent(), (text) => text === '3.8 MB');
    await button('Export 1 file').click();
    await page.locator('[data-gk="export-state"][data-state="done"]').waitFor({ timeout: 60000 });
    const file = join(folder, 'Bounces', 'Tin Roof - master.wav');
    await expect(page.locator('[data-gk="export-state"]').textContent()).resolves.toContain(file);
    // 20 seconds, two channels, 16 bit
    expect(Math.abs(statSync(file).size - 20 * 48000 * 4)).toBeLessThan(4096);

    await page.locator('.w-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await frame().waitFor();
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  test('an Ableton project: what needs audio is asked for, stems are matched, and it becomes a project that plays', async () => {
    const { page, app } = running;
    await menu(app, 'open');
    await shown('welcome');
    // The project that is open is one press away
    await expect(button('Back to Tin Roof').count()).resolves.toBe(1);
    await expect(page.locator('[data-gk="recent"] .c-table-row').allTextContents()).resolves.toEqual([expect.stringMatching(/^Tin RoofAudio filestoday \d\d:\d\d$/)]);

    await pickNext(app, join(folder, 'Paper Kite Project'));
    await page.getByText('Open an Ableton project').click();
    await shown('set');
    await expect(page.locator('.w-h1').textContent()).resolves.toBe('Check Paper Kite');
    await expect(page.locator('[data-gk="tasks"] .c-task b').allTextContents()).resolves.toEqual(['Read the Set', '2 tracks are MIDI', '1 sample was not found', 'Copy the audio', 'Build the project']);
    await expect(page.locator('select[data-gk="set"] option').allTextContents()).resolves.toEqual(['Paper Kite.als', 'Paper Kite demo.als']);
    // With stems chosen and no folder yet, it does not go on
    await expect(button('Import').getAttribute('aria-disabled')).resolves.toBe('true');

    await pickNext(app, join(folder, 'Paper Kite stems'));
    await button('Browse').click();
    await until('the stem to be matched', () => page.locator('.c-tag.is-ok').allTextContents(), (tags) => tags.includes('Paper Kite Keys.wav'));
    await expect(page.locator('.c-tag.is-warn').allTextContents()).resolves.toEqual(['No file with this name']);
    await looksAsKept(page, 'set', '[data-gk="page"]', still);

    await button('Import').click();
    await shown('report');
    await expect(page.locator('.w-headrow .mut').textContent()).resolves.toBe('Paper Kite \u00b7 Paper Kite.als \u00b7 Live 11.3 \u00b7 the original project was not changed');
    await expect(page.locator('.w-rep').nth(2).textContent()).resolves.toContain('Shaker');
    await looksAsKept(page, 'report-set', '[data-gk="page"]', still);

    await button('Open the project').click();
    await frame().waitFor();
    await expect(page.locator('.w-proj').textContent()).resolves.toBe('Paper Kite');
    await until('the tracks', trackNames, (names) => names.includes('Keys') && names.includes('Master'));
    const names = await trackNames();
    expect(names).toEqual(expect.arrayContaining(['Clicks', 'Strum', 'Keys', 'Echo', 'Master']));
    expect(names).not.toContain('Shaker');
    await plays();
    // The Ableton project was only read
    expect(existsSync(join(folder, 'Paper Kite Project', 'project.json'))).toBe(false);
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  test('a project that was open before opens from the list', async () => {
    const { page, app } = running;
    await menu(app, 'open');
    await shown('welcome');
    const recent = page.locator('[data-gk="recent"] .c-table-row');
    await expect(recent.locator('b').allTextContents()).resolves.toEqual(['Paper Kite', 'Tin Roof']);
    await looksAsKept(page, 'welcome-recent', '[data-gk="page"]', still);

    await recent.nth(1).click();
    await frame().waitFor();
    await until('the project', () => page.locator('.w-proj').textContent(), (name) => name === 'Tin Roof');
    await until('the tracks', trackNames, (names) => names.length === 7);
    expect(running.pageErrors).toEqual([]);
  }, 60000);

  // Last: from here on the app's flow no longer hears what is pressed. An import of a few made-up files is through
  // before it can be pressed on, so the window is told of a made-up one that stands still, and what the page asks
  // for is listened to in the flow's place.
  test('an import that runs has a Cancel, which says that it was pressed until the import has ended', async () => {
    const { page, app } = running;
    const real = (await page.evaluate(() => (globalThis as unknown as { gk: { flow(): Promise<unknown> } }).gk.flow())) as FlowView;
    const tell = (screen: Partial<Extract<Screen, { at: 'working' }>>): Promise<void> => {
      const working: Screen = {
        at: 'working', name: 'Tin Roof', from: 'D:\\Music\\Tin Roof', stopping: false, failed: null,
        tasks: [{ state: 'doing', title: 'Copying the audio', note: '3 of 9 files', done: 3, of: 9 }, { state: 'todo', title: 'Making parts and tracks', note: '' }],
        ...screen,
      };
      return app.evaluate(({ BrowserWindow }, given) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:flow', given), { ...real, screen: working } as never);
    };
    const asked = (): Promise<unknown[]> => app.evaluate(() => (globalThis as unknown as { gkAsked: unknown[] }).gkAsked);
    await app.evaluate(({ ipcMain }) => {
      const kept = globalThis as unknown as { gkAsked: unknown[] };
      kept.gkAsked = [];
      ipcMain.removeHandler('gk:flow-act');
      ipcMain.handle('gk:flow-act', (_event, action: unknown) => void kept.gkAsked.push(action));
    });

    await tell({});
    await shown('working');
    await expect(page.locator('.w-h1').textContent()).resolves.toBe('Importing Tin Roof');
    await button('Cancel').click();
    await expect(until('the page to ask for the stop', asked, (all) => all.length > 0)).resolves.toEqual([{ do: 'import-cancel' }]);

    // Pressed: the button says so, and can't be pressed again
    await tell({ stopping: true });
    await button('Stopping').waitFor();
    await expect(button('Stopping').getAttribute('aria-disabled')).resolves.toBe('true');
    await expect(button('Cancel').count()).resolves.toBe(0);
    await button('Stopping').click({ force: true });
    await expect(asked()).resolves.toHaveLength(1);

    // Ended: the page says why it stopped and where what was made is, and the way on is back
    await tell({ tasks: [{ state: 'failed', title: 'Copying the audio', note: '3 of 9 files', done: 3, of: 9 }, { state: 'todo', title: 'Making parts and tracks', note: '' }], failed: 'The import was cancelled. What was made up to then is in D:\\Music\\Groovekeeper\\Tin Roof.' });
    await page.locator('[data-gk="failed"]').waitFor();
    await expect(page.locator('[data-gk="failed"]').textContent()).resolves.toBe('The import was cancelled. What was made up to then is in D:\\Music\\Groovekeeper\\Tin Roof.');
    await expect(button('Stopping').count()).resolves.toBe(0);
    await expect(button('Cancel').count()).resolves.toBe(0);
    await button('Back').click();
    await expect(until('the page to ask to go back', asked, (all) => all.length > 1)).resolves.toEqual([{ do: 'import-cancel' }, { do: 'back' }]);
    expect(running.pageErrors).toEqual([]);
  }, 60000);
});
