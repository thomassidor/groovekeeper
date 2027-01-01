// The moments in the app, with a scripted model in place of Claude: with the arrangement kept and flair picked,
// Arrange adds a move where the song changes. Its card stands in the AI's panel and its mark on the energy line,
// and it is the user's to keep, drop, bring back or have tried again. No login is used and nothing is sent.
// Driven through Playwright; the engine runs with "--device clock".
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeStep } from 'keeperkit/llm';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { makeSong, type Song } from '../../../packages/agent/test/song.ts';
import { EngineClient, startEngine, type Project } from '../../../packages/protocol/src/index.ts';
import { engineProgram } from './find-engine.ts';
import { done, launch, looksAsKept, stillTimes, until, type Running } from './in-app.ts';

const dot = ' \u00b7 ';

describe.skipIf(!engineProgram)('the moments in the app, with a scripted model', () => {
  let folder: string;
  let running: Running;
  let page: Page;
  let song: Song;
  const pageErrors: string[] = [];

  const state = async (): Promise<Project> => (await done(page, 'project.getState', { detail: 'full' })).project!;
  const clipsOf = async (name: string): Promise<number[]> => ((await state()).tracks.find((one) => one.name === name)?.clips ?? []).map((clip) => +clip.lengthSeconds.toFixed(2)).sort((a, b) => a - b);
  const status = (): Promise<string> => page.locator('.ag-status').innerText();
  const button = (words: string) => page.locator('.ag-btns .c-btn, .ag-now .c-btn', { hasText: words });
  const cards = (): Promise<string[]> => page.locator('[data-gk="moment"]').evaluateAll((all) => all.map((one) => `${one.getAttribute('data-state')} ${one.querySelector('.c-act-state')!.textContent}: ${one.querySelector('.c-act-reason')!.textContent}`));
  const card = (at: number) => page.locator('[data-gk="moment"]').nth(at);
  const marks = (): Promise<string | null> => page.locator('[data-gk="timeline"]').getAttribute('data-moments');
  const finish = (summary: string): FakeStep => ({ calls: [{ name: 'finish_stage', input: { summary, needs_ear: ['Whether the move sounds right.'] } }] });

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-moments-app-'));
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    song = await makeSong(client, folder, 'Paper Kites');
    client.close();
    await own.stop();

    running = await launch({ project: join(folder, 'Paper Kites'), userData: join(folder, 'user'), engine: engineProgram! });
    page = running.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    // A drop-out into the chorus the first time; an echo of the voice when another is asked for
    const arrange = (input: Record<string, unknown>): FakeStep[] => [{ calls: [{ name: 'get_moments', input: {} }] }, { calls: [{ name: 'add_moment', input: { section_id: song.chorus, ...input } }] }, finish('One moment, into the chorus.')];
    const scripts = {
      prepare: [[finish('Nothing had to be put right.')]],
      arrange: [arrange({ move: 'drop_out', why: 'The chorus lands harder after a breath.' }), arrange({ move: 'throw', track_id: song.voice, why: 'Softer: the last word rings on.' }), [finish('Nothing more to try.')]],
    };
    await running.app.evaluate((_electron, given) => (globalThis as unknown as { gkScriptAgent: (scripts: unknown) => void }).gkScriptAgent(given), scripts);
  }, 240000);

  afterAll(async () => {
    await running?.app.close();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('with the arrangement kept and flair picked, Arrange adds a moment: its card in the panel, its mark on the energy line', async () => {
    await button('Write brief').click();
    await page.locator('[data-gk="page"][data-at="brief"]').waitFor();
    await page.locator('[data-gk="brief-text"] textarea').fill('Keep it as it is, with a little more life where it changes.');
    await expect(page.locator('[data-gk="arrangement"] .is-on').innerText()).resolves.toMatch(/^Keep it/);
    await page.locator('[data-gk="flair"]').getByText('A little').click();
    await until('flair picked', () => page.locator('[data-gk="flair"]').getAttribute('data-flair'), (flair) => flair === 'little');
    await page.locator('[data-gk="page"] .c-btn', { hasText: 'Start with Prepare' }).click();
    await page.locator('[data-gk="frame"]').waitFor();
    await until('Prepare to finish', status, (line) => /^Prepare \u00b7 finished/.test(line), 90000);
    // There is an Arrange stage after all, for the moments
    await button('Approve, start Arrange').click();
    await until('Arrange to finish', status, (line) => /^Arrange \u00b7 finished in 3 turns/.test(line), 90000);

    expect(await cards()).toEqual(['proposed Moment: Drop-out: everything stops for the last beat before "Chorus". The chorus lands harder after a breath.']);
    await expect(card(0).locator('.c-act-what').innerText()).resolves.toBe(`Into Chorus${dot}bar 2`);
    await expect(card(0).locator('.c-act-meas').innerText()).resolves.toMatch(/^Step into the section: (\+|\u2212)?\d+\.\d LU before, \+\d+\.\d LU with it$/);
    await expect(card(0).locator('.c-btn').allInnerTexts()).resolves.toEqual(['PLAY IT', 'KEEP', 'DROP', 'TRY ANOTHER']);
    // The card stands in place of the step that put the move in: that step is not listed a second time
    await expect(page.locator('[data-gk="step"] .c-act-reason', { hasText: 'Drop-out' }).count()).resolves.toBe(0);
    // Every track stops a beat before the chorus: each clip is in two, with half a second gone
    expect(await clipsOf('Voice')).toEqual([1.5, 2]);
    // Its mark is on the energy line, at bar 2, waiting
    await until('the mark', marks, (all) => all === '2 waiting', 60000);
    await stillTimes(page, '.c-act-time');
    await looksAsKept(page, 'moment-proposed', '.w-agent');
    expect(pageErrors).toEqual([]);
  }, 240000);

  test('Play it, Keep, Drop and Bring back', async () => {
    // Play it: from before the change. (Bar 2 has no two bars before it: from the start.)
    await card(0).locator('.c-btn', { hasText: 'Play it' }).click();
    await until('playback', async () => (await done(page, 'transport.get')).playing, (playing) => playing);
    await done(page, 'transport.stop');

    await card(0).locator('.c-btn', { hasText: 'Keep' }).click();
    await until('kept', cards, (all) => all[0]!.startsWith('kept Kept: Drop-out'));
    await expect(card(0).locator('.c-link').allInnerTexts()).resolves.toEqual(['Play it', 'Drop']);
    await until('the mark, kept', marks, (all) => all === '2 kept');

    await card(0).locator('.c-link', { hasText: 'Drop' }).click();
    await until('dropped', cards, (all) => all[0]!.startsWith('dropped Dropped: Drop-out'));
    await until('no mark', marks, (all) => all === '');
    // The song is whole again
    expect(await clipsOf('Voice')).toEqual([4]);
    await expect(card(0).locator('.c-link').allInnerTexts()).resolves.toEqual(['Bring back']);

    await card(0).locator('.c-link', { hasText: 'Bring back' }).click();
    await until('back', cards, (all) => all[0]!.startsWith('kept Kept: Drop-out'));
    expect(await clipsOf('Voice')).toEqual([1.5, 2]);
    await until('the mark again', marks, (all) => all === '2 kept');
    expect(pageErrors).toEqual([]);
  }, 120000);

  test('Try another: a word for it, and Arrange makes another move at that change', async () => {
    // A kept moment is not tried again: it is dropped, brought back by the AI's first try, and that one tried again
    await card(0).locator('.c-link', { hasText: 'Drop' }).click();
    await until('dropped', cards, (all) => all[0]!.startsWith('dropped'));
    // Words in place of approval run Arrange again: the scripted model's second run adds the echo
    const say = page.locator('[data-gk="say"] textarea');
    await say.fill('One more try at the chorus.');
    await page.locator('[data-gk="say"] .c-btn').click();
    await until('the second moment', cards, (all) => all.length === 2 && all[1]!.startsWith('proposed Moment: Echo throw: the last beat of "Voice" before "Chorus" rings on into it.'), 90000);
    await until('Arrange to wait again', status, (line) => /^Arrange \u00b7 finished/.test(line), 90000);
    expect(await clipsOf('Flair echo')).toEqual([0.5]);

    // "Try another" asks for a word first; Escape takes the question away again
    await card(1).locator('.c-btn', { hasText: 'Try another' }).click();
    await until('asked for a word', () => card(1).getAttribute('data-state'), (now) => now === 'asking');
    const word = card(1).locator('input');
    await expect(word.getAttribute('placeholder')).resolves.toBe('A word, such as \u201csofter\u201d, or none');
    await expect(word.evaluate((element) => element === element.ownerDocument.activeElement)).resolves.toBe(true);
    // The list at its end, wherever the focus going to the field has left it
    await page.locator('.ag-stream').evaluate((list) => void (list.scrollTop = list.scrollHeight));
    await until('the list at its end', () => page.locator('.ag-stream').evaluate((list) => list.scrollHeight - list.scrollTop - list.clientHeight), (left) => left < 1);
    await looksAsKept(page, 'moment-asking', '.w-agent');
    await word.press('Escape');
    await until('not asked', () => card(1).getAttribute('data-state'), (now) => now === 'proposed');
    await card(1).locator('.c-btn', { hasText: 'Try another' }).click();
    await card(1).locator('input').fill('drier');
    await card(1).locator('input').press('Enter');
    // The echo goes, the user's words stand in the list, and Arrange runs (the scripted model's third run adds nothing)
    await until('the echo dropped', cards, (all) => all[1]!.startsWith('dropped Dropped: Echo throw'), 30000);
    await until('the words', () => page.locator('.c-msg').allInnerTexts(), (all) => all.some((one) => one.includes('At the change into "Chorus" (bar 2) I dropped your echo throw. Try another move there, and change nothing else. My word for it: drier')), 30000);
    expect(await clipsOf('Flair echo')).toEqual([]);
    await until('no mark', marks, (all) => all === '');
    expect(pageErrors).toEqual([]);
  }, 240000);
});
