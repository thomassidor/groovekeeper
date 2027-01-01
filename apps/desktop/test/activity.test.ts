// The activity list and A/B in the app: what is done to the project appears as an item with its reason and what it
// set, "Show" picks its track, undo from the list gives the state before the step, and two versions are compared
// while the detail panel says which is heard and how loud each is. With a made-up song behind it.
// Driven through Playwright; the engine runs with "--device clock". What the AI would do is sent as the AI, through
// the door the app opens for its tests.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Meta, type Project, type Transport } from '../../../packages/protocol/src/index.ts';
import { matchWords } from '../src/window/compare/words.ts';
import { engineProgram } from './find-engine.ts';
import { appFolder, asAi, done, launch, looksAsKept, stillTimes, until, writeTone, type Running } from './in-app.ts';

const user: Meta = { source: 'user' };
const minus = '\u2212';
const dot = ' \u00b7 ';
const bpm = 96;

interface Shown {
  seq: number;
  state: string;
  what: string;
  reason: string | null;
  said: string | null;
  links: string[];
}

describe.skipIf(!engineProgram)('the activity list and A/B, with a made-up song', () => {
  let folder: string;
  let running: Running;
  let page: Page;
  const ids: Record<string, string> = {};
  /** How many steps the song was made with, before the app opened it. */
  let madeWith = 0;

  const state = async (): Promise<Project> => (await done(page, 'project.getState', { detail: 'full' })).project!;
  // The project without the counts of its changes and of its log, which never go back
  const body = (project: Project): unknown => ({ ...project, revision: 0, seq: 0 });
  const transport = (): Promise<Transport> => done(page, 'transport.get');
  const ai = <K extends Parameters<typeof asAi>[1]>(name: K, params: Parameters<typeof asAi<K>>[2], reason: string) => asAi(running.app, name, params, reason);

  const shown = (): Promise<Shown[]> =>
    page.locator('[data-gk="step"]').evaluateAll((all) =>
      all.map((item) => ({
        seq: Number(item.getAttribute('data-seq')),
        state: item.querySelector('.c-act-state')!.textContent ?? '',
        what: item.querySelector('.c-act-what')!.textContent ?? '',
        reason: item.querySelector('.c-act-reason')?.textContent ?? null,
        said: item.querySelector('.c-act-meas')?.textContent ?? null,
        links: [...item.querySelectorAll('.c-link')].map((link) => link.textContent ?? ''),
      })),
    );
  // The items of what was done after the app opened the song
  const mine = async (): Promise<Shown[]> => (await shown()).slice(madeWith);
  const untilShown = (what: string, wanted: (items: Shown[]) => boolean): Promise<Shown[]> => until(what, mine, wanted);
  const link = (seq: number, label: string) => page.locator(`[data-gk="step"][data-seq="${seq}"] .c-link`, { hasText: new RegExp(`^${label}$`) });
  const compareButton = () => page.locator('.ag-btns .c-btn', { hasText: 'Compare A/B' });
  const detail = () => page.locator('.w-detail');

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-activity-'));
    const project = join(folder, 'Tin Roof');

    // The song is made by an engine of the test's: making a project and bringing in a file name places on the disk
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    await client.command('project.create', { meta: user, folder: project, name: 'Tin Roof', bpm });
    await client.command('project.setBrief', { meta: user, brief: 'Dry and close, like a small room. The voice in front.' });
    await client.command('section.create', { meta: user, name: 'Verse', startBar: 1, lengthBars: 8 });
    await client.command('section.create', { meta: user, name: 'Chorus', startBar: 9, lengthBars: 8 });
    const tone = join(folder, 'tone.wav');
    writeTone(tone, bpm);
    const assetId = (await client.command('asset.import', { meta: user, path: tone })).asset.id;
    for (const [name, kind, clips] of [['Kick', 'audio', 4], ['Bass', 'audio', 2], ['Guitar', 'audio', 3], ['Lead vocal', 'audio', 2], ['Reverb', 'return', 0]] as const) {
      const { track } = await client.command('track.create', { meta: user, kind, name });
      ids[name] = track.id;
      for (let i = 0; i < clips; i++) await client.command('clip.add', { meta: user, trackId: track.id, assetId, at: { bar: 1 + i * 4 } });
    }
    madeWith = (await client.command('history.list', { meta: user, limit: 200 })).entries.filter((entry) => entry.command !== 'project.create').length;
    client.close();
    await own.stop();

    running = await launch({ project, userData: join(folder, 'user'), engine: engineProgram! });
    page = running.page;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    await until('the list of what was done', shown, (items) => items.length === madeWith, 30000);
  }, 240000);

  afterAll(async () => {
    await running?.app.close();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('what the song was made with is there, oldest first, as the user\u2019s own, with the newest in sight', async () => {
    const items = await shown();
    expect(items).toHaveLength(madeWith);
    expect(items[0]).toMatchObject({ state: 'Kept', what: `You${dot}Project${dot}brief`, reason: null });
    expect(items.map((item) => item.what)).toContain(`You${dot}Sections${dot}Chorus`);
    expect(items.map((item) => item.what)).toContain(`You${dot}Kick${dot}new track`);
    expect(items.map((item) => item.what)).toContain(`You${dot}Reverb${dot}new return`);
    expect(items.at(-1)).toMatchObject({ what: `You${dot}Reverb${dot}new return`, links: ['Show', 'Undo'] });
    expect(items.at(-2)).toMatchObject({ what: `You${dot}Lead vocal${dot}new clip`, links: ['Show', 'Undo to here'] });
    // Where a file was on the disk is not said
    expect(items.find((item) => item.what.endsWith('audio file'))!.said).toBe('File tone.wav');
    expect(JSON.stringify(items)).not.toContain(folder);

    // More than fits: the stream is at its end, where the newest is
    const stream = await page.locator('.ag-stream').evaluate((list) => ({ over: list.scrollHeight - list.clientHeight, left: list.scrollHeight - list.clientHeight - list.scrollTop }));
    expect(stream.over).toBeGreaterThan(0);
    expect(stream.left).toBeLessThan(2);
    // The brief stands on top, and the engine's state at the foot
    await expect(page.locator('[data-gk="brief"]').textContent()).resolves.toBe('Dry and close, like a small room. The voice in front.');
    await expect(page.locator('.ag-status [data-gk="engine"]').textContent()).resolves.toBe('The engine is running.');
  });

  test('without a checkpoint there is nothing to compare with, and the button says so', async () => {
    await expect(compareButton().getAttribute('aria-disabled')).resolves.toBe('true');
    await expect(compareButton().getAttribute('title')).resolves.toBe('There is no checkpoint to compare with yet');
  });

  test('what the AI does appears with its reason and with what it set, from what to what', async () => {
    // A checkpoint is no step: it does not show in the list, and from now on there is something to compare with
    await ai('history.checkpoint', { name: 'Before the mix' }, 'To come back to.');
    await until('the button to compare', () => compareButton().getAttribute('aria-disabled'), (disabled) => disabled === null);
    expect(await mine()).toEqual([]);

    await ai('track.setVolume', { trackId: ids['Lead vocal']!, volumeDb: 3 }, 'The voice goes in front of the band.');
    const { plugin } = await ai('plugin.insert', { trackId: ids.Guitar!, type: 'eq' }, 'Room for the voice.');
    ids.eq = plugin.id;
    await ai('plugin.setParameters', { pluginId: plugin.id, parameters: { 'band4.on': true, 'band4.frequencyHz': 3100, 'band4.gainDb': -3 } }, 'Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus.');
    await ai(
      'batch.apply',
      {
        commands: [
          { command: 'track.setVolume', params: { trackId: ids.Kick!, volumeDb: -2 } },
          { command: 'track.setVolume', params: { trackId: ids.Bass!, volumeDb: -4 } },
          { command: 'track.setPan', params: { trackId: ids.Bass!, pan: -0.1 } },
        ],
      },
      'Kick and bass a little down, so the low end does not push the limiter.',
    );

    const items = await untilShown('the four steps', (all) => all.length === 4);
    expect(items.map(({ seq, ...rest }) => rest)).toEqual([
      { state: 'Kept', what: `Lead vocal${dot}volume`, reason: 'The voice goes in front of the band.', said: `Volume 0.0 to 3.0 dB`, links: ['Show', 'Undo to here'] },
      { state: 'Kept', what: `Guitar${dot}EQ`, reason: 'Room for the voice.', said: 'Added', links: ['Show', 'Undo to here'] },
      {
        state: 'Kept',
        what: `Guitar${dot}EQ`,
        reason: 'Cut 3 dB at 3.1 kHz, so the vocal is clear in the chorus.',
        said: `Band 4 switched on${dot}Band 4 frequency 1.0 to 3.1 kHz${dot}Band 4 gain 0.0 to ${minus}3.0 dB`,
        links: ['Show', 'Undo to here'],
      },
      {
        state: 'Kept',
        what: `2 tracks${dot}3 changes`,
        reason: 'Kick and bass a little down, so the low end does not push the limiter.',
        said: `Kick Volume ${minus}2.0 dB${dot}Bass Volume ${minus}4.0 dB${dot}Bass Pan centre to 10 L`,
        links: ['Show', 'Undo'],
      },
    ]);
    // The time of day, as hours and minutes
    await expect(page.locator('[data-gk="step"] .c-act-time').last().textContent()).resolves.toMatch(/^\d\d:\d\d$/);
  });

  test('"Show" picks the track a step was done to, and the detail panel shows it', async () => {
    const items = await mine();
    await link(items[2]!.seq, 'Show').click();
    await until('the guitar to be picked', () => detail().locator('.dt-title').textContent(), (title) => title === 'Guitar');
    await expect(detail().locator('.c-card-title').allTextContents()).resolves.toEqual(['Levels', 'Spectrum', 'EQ']);
    await expect(page.locator('.w-tl-rows .c-tr.is-selected .c-tr-name').textContent()).resolves.toBe('Guitar');

    // Of a step on several tracks, the first of them
    await link(items[3]!.seq, 'Show').click();
    await until('the kick to be picked', () => detail().locator('.dt-title').textContent(), (title) => title === 'Kick');
    await looksAsKept(page, 'activity', '.w-agent', async () => stillTimes(page, '.c-act-time'));
  });

  test('undo from the list gives the state before the step, and redo the state after', async () => {
    const before = await state();
    await ai('track.setPan', { trackId: ids.Guitar!, pan: 0.4 }, 'The guitar to the right, away from the voice.');
    const afterOne = await state();
    await ai('track.setSend', { trackId: ids['Lead vocal']!, toTrackId: ids.Reverb!, levelDb: -18 }, 'A little room on the voice.');
    const afterTwo = await state();
    await ai('track.setMute', { trackId: ids.Kick!, mute: true }, 'To hear the bass alone.');
    const afterThree = await state();
    const [, , , , pan, send, mute] = await untilShown('three more steps', (all) => all.length === 7);
    expect(mute).toMatchObject({ what: `Kick${dot}mute`, said: 'Muted', links: ['Show', 'Undo'] });
    expect(send).toMatchObject({ what: `Lead vocal${dot}send to Reverb`, said: `To Reverb ${minus}18.0 dB` });

    // The latest by itself
    await link(mute!.seq, 'Undo').click();
    await until('the mute to be taken back', async () => body(await state()), (now) => JSON.stringify(now) === JSON.stringify(body(afterTwo)));
    let items = await untilShown('the mute to be shown as taken back', (all) => all[6]!.state === 'Reverted');
    expect(items[6]!.links).toEqual(['Show', 'Redo']);
    expect(items[5]!.links).toEqual(['Show', 'Undo']);

    // An older one, with what came after it: the project is as it was before that step
    await link(pan!.seq, 'Undo to here').click();
    await until('the project to be as before the three steps', async () => body(await state()), (now) => JSON.stringify(now) === JSON.stringify(body(before)));
    items = await untilShown('all three to be shown as taken back', (all) => all.slice(4).every((item) => item.state === 'Reverted'));
    // What was taken back last comes forward first
    expect(items.slice(4).map((item) => item.links)).toEqual([
      ['Show', 'Redo'],
      ['Show', 'Redo to here'],
      ['Show', 'Redo to here'],
    ]);
    expect(items[3]!.links).toEqual(['Show', 'Undo']);

    // Forward again, one and then the rest
    await link(pan!.seq, 'Redo').click();
    await until('the first step to be back', async () => body(await state()), (now) => JSON.stringify(now) === JSON.stringify(body(afterOne)));
    // The next press is on what the list shows once it has caught up, as a user's is: a press while the list is
    // still behind does nothing (store.test.ts)
    await untilShown('the first step to be shown as back', (all) => all[4]!.state !== 'Reverted' && all[5]!.links.includes('Redo'));
    await link(mute!.seq, 'Redo to here').click();
    await until('all three steps to be back', async () => body(await state()), (now) => JSON.stringify(now) === JSON.stringify(body(afterThree)));
    items = await untilShown('all three to be shown as kept', (all) => all.slice(4).every((item) => item.state === 'Kept'));
    expect(items[6]!.links).toEqual(['Show', 'Undo']);

    // Taken back, and then something else is done: it can't come forward any more, and the item has no way to
    await link(mute!.seq, 'Undo').click();
    await untilShown('the mute to be taken back again', (all) => all[6]!.state === 'Reverted');
    await ai('history.checkpoint', { name: 'After the levels' }, 'To compare with.');
    await ai('track.setVolume', { trackId: ids.Guitar!, volumeDb: -1.5 }, 'The guitar a little down.');
    items = await untilShown('the new step', (all) => all.length === 8);
    expect(items[6]).toMatchObject({ state: 'Reverted', links: ['Show'] });
    expect(items[7]).toMatchObject({ state: 'Kept', what: `Guitar${dot}volume`, said: `Volume 0.0 to ${minus}1.5 dB`, links: ['Show', 'Undo'] });
    expect(running.pageErrors).toEqual([]);
  });

  test('two versions are compared: the panel says which is heard, how loud each is, and what the louder is turned down by', async () => {
    await compareButton().click();
    await until('the comparison to be shown', () => detail().getAttribute('aria-label'), (label) => label === 'Compare');
    const comparing = (await until('both versions to be made', transport, (now) => !!now.comparing?.ready, 120000)).comparing!;
    // A is the latest checkpoint, B the project as it is
    expect(comparing.a.checkpoint?.name).toBe('After the levels');
    expect(comparing.b.checkpoint).toBeNull();
    expect(comparing.hearing).toBe('a');
    expect(comparing.matched).toBe(true);

    await until('the panel to say so', () => page.locator('[data-gk="compare-match"]').getAttribute('data-ready'), (ready) => ready === 'true');
    await expect(page.locator('[data-gk="compare-match"]').textContent()).resolves.toBe(matchWords(comparing, null).text);
    await expect(compareButton().evaluate((button) => button.classList.contains('is-on'))).resolves.toBe(true);
    await expect(detail().locator('.c-card-title').allTextContents()).resolves.toEqual(['A', 'B', 'What changed']);
    const cards = () =>
      detail()
        .locator('.dt-body > .c-card')
        .evaluateAll((all) => all.map((card) => ({ labs: [...card.querySelectorAll('.c-card-head .lab')].map((one) => one.textContent), picked: card.querySelector('.c-in-v')?.textContent ?? null, rows: [...card.querySelectorAll('.c-kv')].map((row) => `${row.children[0]!.textContent}: ${row.children[1]!.textContent}`) })));
    let now = await cards();
    const lufs = (value: number | null): string => `Loudness: ${value!.toFixed(1).replace('-', minus)} LUFS`;
    expect(now[0]!.labs).toEqual([`checkpoint${dot}playing`]);
    expect(now[0]!.picked).toMatch(/^After the levels \u00b7 \d\d:\d\d$/);
    expect(now[0]!.rows[0]).toBe(lufs(comparing.a.loudnessLufs));
    expect(now[1]!.labs).toEqual(['as it is']);
    expect(now[1]!.picked).toBe('The project now');
    expect(now[1]!.rows[0]).toBe(lufs(comparing.b.loudnessLufs));
    // One step lies between the checkpoint and now: the guitar's volume
    expect(now[2]!.rows).toEqual(['Steps between: 1', 'Tracks changed: 1 of 6', 'Measured over: the whole song']);

    // The other side by a click, and back by the key
    await detail().locator('.c-seg-item', { hasText: /^B$/ }).click();
    await until('B to be heard', transport, (t) => t.comparing?.hearing === 'b');
    now = await until('the panel to say that B plays', cards, (all) => all[1]!.labs[0] === `as it is${dot}playing`);
    expect(now[0]!.labs).toEqual(['checkpoint']);
    await expect(detail().locator('.c-seg-item.is-on').textContent()).resolves.toBe('B');
    await looksAsKept(page, 'compare', '.w-detail', async () => stillTimes(page, '.cmp-pick .c-in-v'));
    await page.keyboard.press('a');
    await until('A to be heard', transport, (t) => t.comparing?.hearing === 'a');
    await page.keyboard.press('b');
    await until('B to be heard again', transport, (t) => t.comparing?.hearing === 'b');
  });

  test('another version is picked from the list of checkpoints', async () => {
    await expect(page.locator('[data-gk="compare-a"] option').allTextContents()).resolves.toEqual(['The project now', expect.stringMatching(/^After the levels/), expect.stringMatching(/^Before the mix/)]);
    const first = (await state()).checkpoints.find((checkpoint) => checkpoint.name === 'Before the mix')!;
    await page.locator('[data-gk="compare-a"]').selectOption(first.id);
    const comparing = (await until('the other two versions to be made', transport, (now) => !!now.comparing?.ready && now.comparing.a.checkpoint?.id === first.id, 120000)).comparing!;
    await until('the panel to say so', () => page.locator('[data-gk="compare-match"]').textContent(), (text) => text === matchWords(comparing, null).text);
    expect(comparing.matched).toBe(true);
    await expect(detail().locator('.cmp-pick .c-in-v').first().textContent()).resolves.toMatch(/^Before the mix/);
  });

  test('"Close" ends it, and a change to the project ends one too', async () => {
    await detail().locator('.c-btn', { hasText: 'Close' }).click();
    await until('the comparison to end', transport, (now) => now.comparing === null);
    await until('the track to be shown again', () => detail().getAttribute('aria-label'), (label) => label === 'Selected track');
    await expect(compareButton().evaluate((button) => button.classList.contains('is-on'))).resolves.toBe(false);

    // Three of the four go far down: the checkpoint is now the louder one by far, and it is the one played quieter
    await ai(
      'batch.apply',
      { commands: ['Kick', 'Bass', 'Guitar'].map((name) => ({ command: 'track.setVolume', params: { trackId: ids[name]!, volumeDb: -30 } })) },
      'Only the voice, to hear it alone.',
    );
    await compareButton().click();
    const comparing = (await until('a new comparison', transport, (now) => !!now.comparing?.ready, 120000)).comparing!;
    expect(comparing.a.gainDb).toBeLessThan(-1);
    expect(comparing.b.gainDb).toBe(0);
    const quieter = `${(-comparing.a.gainDb).toFixed(1)} dB quieter`;
    await until('the panel to say so', () => page.locator('[data-gk="compare-match"]').textContent(), (text) => text === `Matched loudness${dot}A played ${quieter}`);
    await expect(detail().locator('.dt-body > .c-card').nth(0).locator('.c-kv').nth(1).textContent()).resolves.toBe(`Played${quieter}`);
    await expect(detail().locator('.dt-body > .c-card').nth(1).locator('.c-kv').nth(1).textContent()).resolves.toBe('Playedas it is');
    await ai('track.setPan', { trackId: ids.Bass!, pan: 0 }, 'The bass back to the middle.');
    await until('the comparison to end by the change', transport, (now) => now.comparing === null);
    await until('the track to be shown again', () => detail().getAttribute('aria-label'), (label) => label === 'Selected track');
    expect(running.pageErrors).toEqual([]);
  });
});
