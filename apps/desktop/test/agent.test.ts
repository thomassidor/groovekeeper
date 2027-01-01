// The AI's work in the app, with a scripted model in place of Claude: the brief, a staged run from Prepare to
// Master with approval and feedback, going back, and the plan's limit. No login is used and nothing is sent.
// Driven through Playwright; the engine runs with "--device clock".
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeStep } from 'keeperkit/llm';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { measureMix, type AgentEngine } from '../../../packages/agent/src/measure.ts';
import { makeSong, type Song } from '../../../packages/agent/test/song.ts';
import { EngineClient, startEngine, type Project } from '../../../packages/protocol/src/index.ts';
import type { AgentView } from '../src/agent-view.ts';
import { engineProgram } from './find-engine.ts';
import { done, launch, looksAsKept, stillTimes, until, type Running } from './in-app.ts';

const dot = ' \u00b7 ';

describe.skipIf(!engineProgram)('the AI at work in the app, with a scripted model', () => {
  let folder: string;
  let running: Running;
  let page: Page;
  let song: Song;
  let runs: string;
  /** What the scripted model does to master the song. */
  let byTheBook: FakeStep[] = [];

  const state = async (): Promise<Project> => (await done(page, 'project.getState', { detail: 'full' })).project!;
  const track = async (id: string) => (await state()).tracks.find((one) => one.id === id)!;
  const script = (scripts: Record<string, FakeStep[][]>): Promise<void> =>
    running.app.evaluate((_electron, given) => (globalThis as unknown as { gkScriptAgent: (scripts: unknown) => void }).gkScriptAgent(given), scripts);
  const status = (): Promise<string> => page.locator('.ag-status').innerText();
  const stages = (): Promise<string[]> => page.locator('.c-stage').evaluateAll((all) => all.map((one) => `${one.querySelector('.c-stage-name')!.textContent} ${one.querySelector('.c-stage-note')!.textContent}`));
  // What can be pressed for the AI's work: under the field what is beside the point (Compare A/B), and after it the
  // one button on top of the panel, which is what to do now
  const buttonsIn = (where: string): Promise<string[]> => page.locator(`${where} .c-btn`).evaluateAll((all) => all.map((one) => `${one.textContent}${one.classList.contains('is-disabled') ? ' (off)' : ''}`));
  const buttons = async (): Promise<string[]> => [...(await buttonsIn('.ag-btns')), ...(await buttonsIn('.ag-now'))];
  const button = (words: string) => page.locator('.ag-btns .c-btn, .ag-now .c-btn', { hasText: words });
  const next = (): Promise<string> => page.locator('[data-gk="next"]').innerText();
  const statusIs = (what: string, wanted: RegExp): Promise<string> => until(what, status, (line) => wanted.test(line), 90000);
  // The AI's work as the window was last told of it, and a made-up one put in its place: for what a scripted run
  // is through too fast to be looked at
  const told = (): Promise<AgentView> => page.evaluate(() => (globalThis as unknown as { gk: { agent(): Promise<unknown> } }).gk.agent()) as Promise<AgentView>;
  const tell = (view: AgentView): Promise<void> =>
    running.app.evaluate(({ BrowserWindow }, given) => BrowserWindow.getAllWindows()[0]!.webContents.send('gk:agent', given), view as never);

  const quieter = (trackId: string, volumeDb: number, reason: string, direction = 'down'): FakeStep => ({
    calls: [{ name: 'edit_mix', input: { reason, goal: { measure: 'integrated_lufs', of: trackId, direction }, commands: [{ command: 'track.setVolume', params: { trackId, volumeDb } }] } }],
  });
  const finish = (summary: string, ear: string): FakeStep => ({ calls: [{ name: 'finish_stage', input: { summary, needs_ear: [ear] } }] });
  const scripts = (master: FakeStep[][] = []): Record<string, FakeStep[][]> => ({
    prepare: [[{ calls: [{ name: 'measure', input: { what: 'mix' } }] }, quieter(song.bass, -14, 'The bass is brought in line with the others.'), finish('The bass was turned down 2 dB. There is room left for the master.', 'Whether the bass still carries the song.')]],
    mix: [
      [quieter(song.guitar, -18, 'The guitar comes down so that the voice is heard.'), finish('The guitar was turned down 6 dB, so it covers the voice less.', 'Whether the voice now sits in front.')],
      [quieter(song.bass, -11, 'The bass comes up, as asked.', 'up'), finish('The bass is 3 dB up again, as you asked.', 'Whether the bass is right now.')],
    ],
    master,
  });

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'gk-agent-app-'));
    // The song is made by an engine of the test's: making a project and bringing in a file name places on the disk
    const own = await startEngine({ program: engineProgram!, device: 'clock', settings: join(folder, 'user', 'engine') });
    const client = await EngineClient.connect(own.port, own.token);
    song = await makeSong(client, folder, 'Paper Kites');
    client.close();
    await own.stop();
    runs = join(folder, 'Paper Kites', 'runs');

    running = await launch({ project: join(folder, 'Paper Kites'), userData: join(folder, 'user'), engine: engineProgram! });
    page = running.page;
    await page.locator('[data-gk="timeline"]').waitFor({ timeout: 60000 });
    await script(scripts());
  }, 240000);

  afterAll(async () => {
    await running?.app.close();
    if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test('before anything is started: every stage is to come, and the panel offers the brief and a start', async () => {
    await until('the buttons', buttons, (all) => all.length === 2);
    // Without a brief, the one filled button is the way to its page: a run is started from there
    expect(await buttons()).toEqual(['Compare A/B (off)', 'Write brief']);
    await expect(page.locator('.ag-brief .c-btn').count()).resolves.toBe(0);
    expect(await status()).toBe('The engine is running.');
    expect(await stages()).toEqual(['1 Prepare to come', '2 Arrange to come', '3 Mix to come', '4 Master to come']);
    await expect(page.locator('[data-gk="say"]').count()).resolves.toBe(0);
  });

  test('the brief: what is written and chosen there is kept, and the run starts from it', async () => {
    await button('Write brief').click();
    await page.locator('[data-gk="page"][data-at="brief"]').waitFor();
    const tag = (): Promise<string | null> => page.locator('[data-gk="page"] .w-bar .c-tag').first().textContent();
    const start = page.locator('[data-gk="page"] .c-btn', { hasText: 'Start with Prepare' });
    await expect(tag()).resolves.toBe('A scripted model');
    // The main window is under the page as it was, and is neither seen nor reached
    await expect(page.locator('[data-gk="frame"]').isVisible()).resolves.toBe(false);

    // On an API key the page says so, and asks nothing of Claude Code. Without a key there is no start, and the
    // page says where a key is entered.
    const real = await told();
    await tell({ ...real, scripted: false, runsOn: { use: 'api', model: 'opus', effort: 'high', hasKey: false, canKeep: true, held: null } });
    await until('the tag of the key', tag, (words) => words === `API key${dot}none saved`);
    await expect(page.locator('[data-gk="no-key"]').innerText()).resolves.toBe('The AI is set to run on an API key, but none is saved. Add one in Settings, or switch to Claude Code.');
    await expect(start.getAttribute('aria-disabled')).resolves.toBe('true');
    await looksAsKept(page, 'brief-no-key', '[data-gk="page"]');
    await tell({ ...real, scripted: false, runsOn: { use: 'api', model: 'opus', effort: 'high', hasKey: true, canKeep: true, held: null } });
    await until('the tag of the key', tag, (words) => words === `API key${dot}saved`);
    await expect(start.getAttribute('aria-disabled')).resolves.toBeNull();
    await expect(page.locator('[data-gk="page"] .w-foot .mut').innerText()).resolves.toBe('Uses your API key. Anthropic bills what is used.');
    await expect(page.locator('[data-gk="no-key"]').count()).resolves.toBe(0);
    await tell(real);
    await until('the scripted model again', tag, (words) => words === 'A scripted model');
    await page.locator('[data-gk="brief-text"] textarea').fill('Close and dry. The voice in front, the bass steady.');
    await page.locator('[data-gk="master-for"]').selectOption('Loud');
    await until('the target', () => page.locator('.cmp-pick .c-in-v').innerText(), (words) => words === `Loud${dot}\u22129 LUFS, \u22121 dBTP`);
    await page.locator('[data-gk="master-for"]').selectOption('Streaming');
    // The two limits are not the song's: they are in Settings, and a run takes what stands there
    await expect(page.locator('input[aria-label="Edits per stage"]').count()).resolves.toBe(0);
    await page.evaluate(() => (globalThis as unknown as { gk: { agentAct(action: unknown): Promise<unknown> } }).gk.agentAct({ do: 'limits', edits: 12 }));
    await until('the limit', async () => (await told()).limits.edits, (edits) => edits === 12);
    // The arrangement: kept unless the user says otherwise
    // …and with it kept, nothing is added unless the user picks flair: the moments are then all Arrange does
    const flair = page.locator('[data-gk="flair"]');
    const flairIs = (): Promise<string> => Promise.all([flair.getAttribute('data-flair'), flair.locator('.c-seg-item.is-on').innerText(), flair.locator('.c-seg').getAttribute('aria-disabled'), flair.locator('.c-help').innerText()]).then((all) => all.map(String).join(' | '));
    await expect(flairIs()).resolves.toBe('none | NONE | null | Nothing is added: only Prepare, Mix and Master run.');
    await flair.getByText('A little').click();
    await until('flair with the arrangement kept', flairIs, (words) => words === 'little | A LITTLE | null | Arrange adds up to three small moves where the song changes most, and nothing else.');
    await page.locator('[data-gk="arrangement"]').getByText('Build a new one').click();
    await until('the arrangement chosen', () => page.locator('[data-gk="arrangement"] .is-on').innerText(), (words) => words.startsWith('Build a new one'));
    // With an arrangement of the AI's: a little, unless the user picks otherwise
    await until('flair, a little', flairIs, (words) => words === 'little | A LITTLE | null | Up to three small moves where the song changes most. A section that comes back differs in one thing.');
    await flair.getByText('Plenty').click();
    await until('flair, plenty', flairIs, (words) => words === 'plenty | PLENTY | null | A move at each change of section where one helps. Sections that come back differ more, and a breakdown may be built.');
    await flair.getByText('None').click();
    await until('flair, none', flairIs, (words) => words === 'none | NONE | null | Nothing is added. A section that comes back may be a copy.');
    await page.locator('[data-gk="arrangement"]').getByText('Keep it').click();
    await until('the arrangement kept', () => page.locator('[data-gk="arrangement"] .is-on').innerText(), (words) => words.startsWith('Keep it'));
    await until('no flair with it, until it is picked', flairIs, (words) => words.startsWith('none | NONE | null | Nothing is added: only'));
    // A track is left as it is from here, as from the timeline
    await expect(page.locator('[data-gk="as-is"]').count()).resolves.toBe(0);
    await done(page, 'track.setLocked', { trackId: song.voice, locked: true });
    await until('the track that is left as is', () => page.locator('[data-gk="as-is"]').allInnerTexts(), (all) => all.join() === 'Voice');
    await done(page, 'track.setLocked', { trackId: song.voice, locked: false });
    await until('none left as is', () => page.locator('[data-gk="as-is"]').count(), (count) => count === 0);
    await stillTimes(page, '.c-act-time');
    await looksAsKept(page, 'brief', '[data-gk="page"]');

    await start.click();
    await page.locator('[data-gk="page"][data-at="brief"]').waitFor({ state: 'detached' });
    await page.locator('[data-gk="frame"]').waitFor();
    await statusIs('Prepare to finish', /^Prepare \u00b7 finished in 3 turns \u00b7 [\d,]+ tokens$/);
    expect((await state()).brief).toBe('Close and dry. The voice in front, the bass steady.');
    expect(await stages()).toEqual(['1 Prepare your turn', '2 Arrange kept as it was', '3 Mix to come', '4 Master to come']);
    // Approving sets the next stage to work, and the button says so
    expect(await buttons()).toEqual(['Compare A/B', 'Approve, start Mix']);
    // On top of the panel: where the work stands and what to do now, over the one button for it
    await expect(next()).resolves.toBe('Prepare is done. Listen, then approve.');
    await expect(page.locator('.ag-now .c-btn').allInnerTexts()).resolves.toEqual([expect.stringMatching(/^approve, start mix$/i)]);
    // The stage that waits is not folded: its steps are there to be looked at
    await expect(page.locator('[data-gk="stage-fold"]').count()).resolves.toBe(0);
    // The brief can be changed from here on, by the small button under it
    await expect(page.locator('.ag-brief .c-btn').innerText()).resolves.toMatch(/^change brief$/i);
    expect((await track(song.bass)).volumeDb).toBe(-14);

    // The edit stands in the list as the AI's, with its reason and what it measured
    const edit = page.locator('[data-gk="step"]').last();
    await expect(edit.locator('.c-act-what').innerText()).resolves.toBe(`Bass${dot}volume`);
    await expect(edit.locator('.c-act-reason').innerText()).resolves.toBe('The bass is brought in line with the others.');
    await expect(edit.locator('.c-act-meas').innerText()).resolves.toMatch(/^Integrated loudness in LUFS of "Bass", down: \u2212[\d.]+ before, \u2212[\d.]+ after$/);
    // Where the stage ended, what it says, and what is left to a human ear
    const end = page.locator('[data-gk="stage-end"][data-stage="prepare"]');
    await expect(end.locator('.c-act-what').innerText()).resolves.toBe(`Prepare${dot}1 edit`);
    await expect(end.locator('.c-act-reason').innerText()).resolves.toBe('1 kept, 0 reverted. Measured when it finished:');
    await expect(page.locator('[data-gk="summary"]').last().innerText()).resolves.toBe('The bass was turned down 2 dB. There is room left for the master.');
    await expect(page.locator('[data-gk="needs-ear"] li').allInnerTexts()).resolves.toEqual(['Whether the bass still carries the song.']);
    // What was sent is in the project's runs folder, and the limit that was typed went with it
    expect(readdirSync(runs).filter((name) => name.includes(' prepare '))).toHaveLength(1);
    expect(existsSync(join(runs, 'progress.json'))).toBe(true);
    await stillTimes(page, '.c-act-time');
    await looksAsKept(page, 'agent-waiting', '.w-agent');
  }, 180000);

  test('approve goes on to the next stage; words in place of approval run the stage again', async () => {
    await button('Approve, start Mix').click();
    await statusIs('Mix to finish', /^Mix \u00b7 finished in 2 turns/);
    expect(await stages()).toEqual(['1 Prepare kept', '2 Arrange kept as it was', '3 Mix your turn', '4 Master to come']);
    expect((await track(song.guitar)).volumeDb).toBe(-18);

    // A few lines to write in, with a button that sends them; Enter sends too, and Shift+Enter begins a new line
    const say = page.locator('[data-gk="say"] textarea');
    const send = page.locator('[data-gk="say"] .c-btn');
    await expect(say.getAttribute('placeholder')).resolves.toBe('Say what to change');
    await expect(send.getAttribute('aria-disabled')).resolves.toBe('true');

    // A note written at a place in the timeline is put in this field, with the place before it, and the field
    // is gone to: it is finished and sent from here. A second one goes under the first.
    const lanes = (await page.locator('[data-gk="timeline"]').boundingBox())!;
    await page.mouse.click(lanes.x + 35, lanes.y + 60, { button: 'right' });
    const box = page.locator('[data-gk="note"]');
    await expect(box.locator('[data-gk="note-waits"]').count()).resolves.toBe(0);
    await page.keyboard.type('the guitar covers the voice');
    await page.keyboard.press('Enter');
    const first = await until('the note in the field', () => say.inputValue(), (words) => words !== '');
    // (On the energy line in the ruler: a place in the song, with its section, on no track)
    expect(first).toMatch(/^At bar \d+ \(0:\d\d, [^)]+\): the guitar covers the voice$/);
    await expect(page.evaluate('document.activeElement === document.querySelector(\'[data-gk="say"] textarea\')')).resolves.toBe(true);
    await expect(send.getAttribute('aria-disabled')).resolves.toBeNull();
    await page.mouse.click(lanes.x + 35, lanes.y + 60, { button: 'right' });
    await page.keyboard.type('and the bass too');
    await box.getByRole('button', { name: /^Puts the note in the field/ }).click();
    await until('both notes in the field', () => say.inputValue(), (words) => words === `${first}\n${first.replace('the guitar covers the voice', 'and the bass too')}`);
    // Nothing was sent by it
    await expect(page.locator('.c-msg').count()).resolves.toBe(0);
    await say.fill('');

    await say.fill('The bass is');
    await say.press('Shift+Enter');
    await expect(say.inputValue()).resolves.toBe('The bass is\n');
    await say.fill('The bass is too quiet now.');
    await expect(send.getAttribute('aria-disabled')).resolves.toBeNull();
    await say.press('Enter');
    await until('the bass up', async () => (await track(song.bass)).volumeDb, (db) => db === -11, 90000);
    await statusIs('Mix to finish again', /^Mix \u00b7 finished in 4 turns/);
    await expect(page.locator('.c-msg').last().innerText()).resolves.toBe('The bass is too quiet now.');
    await expect(page.locator('[data-gk="summary"]').last().innerText()).resolves.toBe('The bass is 3 dB up again, as you asked.');
    // The pointer over what was written, by either side, and over the field: the text cursor, since it can be
    // marked and copied, or typed in. Over a link in what the AI did: a hand.
    const pointer = (selector: string): Promise<string> =>
      page.evaluate(`(() => { const all = document.querySelectorAll(${JSON.stringify(selector)}); const one = all[all.length - 1]; return one ? getComputedStyle(one).cursor + ' ' + getComputedStyle(one).userSelect : 'none there'; })()`) as Promise<string>;
    for (const read of ['.c-msg p', '[data-gk="summary"]', '.c-act-reason', '[data-gk="say"] textarea']) await expect(pointer(read), read).resolves.toMatch(/^text (text|auto)$/);
    await expect(pointer('.ag-stream .c-link')).resolves.toBe('pointer none');
    await expect(page.locator('[data-gk="stage-end"][data-stage="mix"] .c-act-what').innerText()).resolves.toBe(`Mix${dot}2 edits`);
    await expect(say.inputValue()).resolves.toBe('');
  }, 180000);

  test('the master lands on the target; then all is done, and can be exported or gone back on', async () => {
    // The scripted model is given the gain that closes the gap, as a model would work it out from what it measured
    const throughThePage: AgentEngine = { command: (name, params) => done(page, name, Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'meta')) as never) };
    const lufs = (await measureMix(throughThePage, { source: 'user' })).loudness.integratedLufs!;
    const gainDb = Math.round((-14 - lufs) * 10) / 10;
    const limiter: FakeStep = {
      calls: [{ name: 'edit_plugins', input: { reason: 'A limiter last on the master brings the mix up to the target.', goal: { measure: 'integrated_lufs', of: 'mix', direction: 'to', target: -14 }, commands: [{ command: 'plugin.insert', params: { trackId: song.master, type: 'limiter', parameters: { gainDb, ceilingDb: -1 } } }] } }],
    };
    byTheBook = [limiter, finish('A limiter on the master brings the mix to the target loudness.', 'Whether the limiter can be heard working.')];
    await script(scripts([byTheBook]));
    // Where the work stood was kept with the project: the app goes on from there
    await statusIs('Mix as it stood', /^Mix \u00b7 finished in 4 turns/);

    expect(await buttons()).toEqual(['Compare A/B', 'Approve, start Master']);
    await button('Approve, start Master').click();
    await statusIs('Master to finish', /^Master \u00b7 finished in 2 turns/);
    await expect(page.locator('[data-gk="stage-end"][data-stage="master"] .c-act-meas').innerText()).resolves.toMatch(/Integrated loudness \u22121[34]\.\d LUFS; the target is \u221214\.0 LUFS, within 0\.5\. True peak/);
    // The last stage sets nothing going
    expect(await buttons()).toEqual(['Compare A/B', 'Approve master']);
    // The list is at its newest, and stays there when what stands in it grows without a new entry: a real model's
    // summary is longer than the panel is high
    const fromEnd = (): Promise<number> => page.locator('.ag-stream').evaluate((list) => list.scrollHeight - list.scrollTop - list.clientHeight);
    expect(await fromEnd()).toBeLessThan(8);
    const asItIs = await told();
    const longer = asItIs.chat.map((line, index) => (index === asItIs.chat.length - 1 ? { ...line, words: `${line.words}\n\n${'The low end is steadier now, and the voice sits in front. '.repeat(40)}` } : line));
    const before = await page.locator('.ag-stream').evaluate((list) => list.scrollHeight);
    await tell({ ...asItIs, chat: longer });
    await until('the longer words to stand in the list', () => page.locator('.ag-stream').evaluate((list) => list.scrollHeight), (height) => height > before + 200);
    expect(await fromEnd()).toBeLessThan(8);
    await tell(asItIs);
    await until('the words as they were', () => page.locator('.ag-stream').evaluate((list) => list.scrollHeight), (height) => height === before);

    // A track the mix left without devices no longer says that the Mix stage is still to add some
    const bare = (await state()).tracks.find((track) => track.kind !== 'master' && track.plugins.length === 0);
    if (!bare) throw new Error('The made-up song has no track without devices after its mix: this check needs one.');
    await page.locator('.w-tl-rows .c-tr-name', { hasText: new RegExp(`^${bare.name}$`) }).click();
    await until('the track without devices to be shown', () => page.locator('.w-detail .c-state').innerText(), (words) => words.includes('The Mix stage added none to this track.'));
    await expect(page.locator('.w-detail .c-state').innerText()).resolves.toMatch(/^No devices\n/);
    await button('Approve master').click();
    await statusIs('all done', /^Done \u00b7 9 turns \u00b7 [\d,]+ tokens$/);
    expect(await stages()).toEqual(['1 Prepare kept', '2 Arrange kept as it was', '3 Mix kept', '4 Master kept']);
    expect(await buttons()).toEqual(['Compare A/B', 'Export']);
    expect((await state()).checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare', 'After Mix', 'After Mix', 'After Master']);

    // Back to before the master undoes a whole stage: it is asked first, and Cancel and Escape leave all as it is
    // Every stage is approved: each is one line, which says what it came to and folds out to all of it
    await expect(next()).resolves.toBe('Every stage is done. Listen, then export.');
    const folds = page.locator('[data-gk="stage-fold"]');
    await expect(folds.evaluateAll((all) => all.map((one) => `${one.getAttribute('data-stage')} ${one.getAttribute('data-open')}`))).resolves.toEqual(['prepare false', 'mix false', 'master false']);
    await expect(folds.nth(1).innerText()).resolves.toMatch(/^mix\s+\d+ edits? kept(, \d+ reverted)?$/i);
    await expect(folds.locator('[data-gk="step"]').count()).resolves.toBe(0);
    const masterFold = page.locator('[data-gk="stage-fold"][data-stage="master"]');
    await masterFold.locator('.c-fold-head').click();
    await expect(masterFold.getAttribute('data-open')).resolves.toBe('true');
    await expect(masterFold.locator('[data-gk="step"]').count()).resolves.toBeGreaterThan(0);
    await expect(masterFold.locator('[data-gk="step"] .c-link').first().innerText()).resolves.toBe('Show');
    // Folded in again with Enter, and out again
    await masterFold.locator('.c-fold-head').press('Enter');
    await expect(masterFold.locator('[data-gk="step"]').count()).resolves.toBe(0);
    await masterFold.locator('.c-fold-head').press('Enter');

    const back = page.locator('[data-gk="stage-end"][data-stage="master"] .c-link', { hasText: 'Back to before Master' });
    const ask = page.locator('[data-gk="ask-back"] .c-dialog');
    await back.click();
    await expect(ask.locator('h3').innerText()).resolves.toBe('Go back to before Master?');
    await expect(ask.locator('.c-dialog-body').innerText()).resolves.toContain('The project goes back to how it was before Master. Master will have to run again.');
    await expect(ask.locator('.c-btn').allInnerTexts()).resolves.toEqual([expect.stringMatching(/^cancel$/i), expect.stringMatching(/^go back to before master$/i)]);
    await looksAsKept(page, 'agent-ask-back', '[data-gk="ask-back"] .c-dialog');
    await ask.locator('.c-btn', { hasText: 'Cancel' }).click();
    await expect(ask.count()).resolves.toBe(0);
    await back.click();
    await ask.waitFor();
    await page.keyboard.press('Escape');
    await expect(ask.count()).resolves.toBe(0);
    expect((await track(song.master)).plugins).toHaveLength(1);
    expect((await stages())[3]).toBe('4 Master kept');

    // Said yes to: the limiter is gone, and the stage is next again
    await back.click();
    await ask.locator('.c-btn.is-primary').click();
    await expect(ask.count()).resolves.toBe(0);
    await until('the master as it was', async () => (await track(song.master)).plugins.length, (count) => count === 0);
    await until('the stages', stages, (all) => all[3] === '4 Master next');
    expect(await buttons()).toEqual(['Compare A/B', 'Start master']);
    await expect(status()).resolves.toMatch(/^Ready \u00b7 Mix took 4 turns/);
  }, 240000);

  test('the plan\u2019s limit: the stage is paused and says so, nothing is lost, and it is taken up again', async () => {
    // (A stage that was gone back on starts anew: its first run is the one that meets the limit)
    await script(scripts([[{ error: 'usage_limit' }], byTheBook]));
    await until('the buttons', buttons, (all) => all.includes('Start master'));
    await button('Start master').click();
    await page.locator('.c-banner').waitFor({ timeout: 60000 });
    await expect(page.locator('.c-banner').innerText()).resolves.toContain('Your Claude plan has reached its limit');
    await expect(page.locator('.c-banner').innerText()).resolves.toContain('Master is paused: 0 edits so far, and nothing is lost.');
    // Paused, what was done so far can be compared with how it was, and the stage taken up again
    expect(await buttons()).toEqual(['Compare A/B', 'Resume master']);
    await expect(page.locator('.ag-tip').count()).resolves.toBe(0);
    expect((await stages())[3]).toBe('4 Master plan limit');
    await expect(status()).resolves.toMatch(/^Master \u00b7 paused at edit 0 of 12/);
    // (The foot alone: in the list above it, a step and a line of the AI's from the same second stand in either
    // order, so the whole panel is not the same picture every time)
    await looksAsKept(page, 'agent-paused', '.ag-foot');

    await page.locator('.c-banner .c-btn', { hasText: 'Resume now' }).click();
    await statusIs('Master to finish', /^Master \u00b7 finished in/);
    await expect(page.locator('.c-banner').count()).resolves.toBe(0);
    expect((await track(song.master)).plugins).toHaveLength(1);
    expect(running.pageErrors).toEqual([]);
  }, 180000);

  test('an AI from outside works on the song through MCP, and the window follows', async () => {
    // The door is opened as the switch in Settings opens it
    const door = (on: boolean): Promise<void> => page.evaluate((to) => (globalThis as unknown as { gk: { agentAct(action: unknown): Promise<void> } }).gk.agentAct({ do: 'outside', on: to }), on);
    const file = join(folder, 'user', 'mcp.json');
    expect(existsSync(file)).toBe(false);
    await door(true);
    await until('the file with the address and the token', async () => existsSync(file), (there) => there);
    const at = JSON.parse(readFileSync(file, 'utf8')) as { url: string; token: string };
    let id = 0;
    const tool = async (name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> => {
      const answer = await fetch(at.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${at.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
      });
      const { result } = (await answer.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
      return { text: result.content.map((one) => one.text).join('\n'), isError: !!result.isError };
    };

    const begun = await tool('begin_stage', { stage: 'mix' });
    expect(begun.isError).toBe(false);
    expect(begun.text).toContain('Stage: Mix.');
    await until('the window to say who is at work', status, (line) => line === 'An AI from outside \u00b7 Mix');

    const steps = page.locator('[data-gk="step"]');
    const before = await steps.count();
    const edit = await tool('edit_mix', {
      reason: 'From outside: the guitar comes down a little more.',
      goal: { measure: 'integrated_lufs', of: song.guitar, direction: 'down' },
      commands: [{ command: 'track.setVolume', params: { trackId: song.guitar, volumeDb: -20 } }],
    });
    expect(edit.isError).toBe(false);
    expect(edit.text).toMatch(/^Kept\b/);
    expect((await track(song.guitar)).volumeDb).toBe(-20);
    await until('the step to be in the list', () => steps.count(), (count) => count === before + 1);
    await expect(steps.last().innerText()).resolves.toContain('From outside: the guitar comes down a little more.');
    // …with what it measured, as for the app's own AI
    await until('what the edit measured', () => steps.last().innerText(), (words) => /Integrated loudness in LUFS of "Guitar", down: .+ before, .+ after/.test(words));

    // Closed again: nothing answers, the file is gone, and the window is back at the app's own work
    await door(false);
    await until('the window to be back at its own work', status, (line) => /^Master /.test(line));
    expect(existsSync(file)).toBe(false);
    await expect(tool('get_project', {})).rejects.toThrow();
    expect(running.pageErrors).toEqual([]);
  }, 120000);

  // A scripted run is through before it can be looked at: the window is told of a made-up one that stands still
  test('while a stage runs: what the AI is changing is marked in every place, the time it thinks is counted, and Stop says that it was pressed', async () => {
    const real = await told();
    const limiter = (await track(song.master)).plugins[0]!;
    const atWork: AgentView = {
      ...real,
      // Without what was said so far: a step and a line of the AI's from the same second stand in either order in
      // the list, and the picture below is to be the same every time
      chat: [],
      running: 'master',
      turn: 2,
      since: null,
      stages: real.stages.map((one) => (one.stage === 'master' ? { ...one, status: 'running' as const } : one)),
      working: { reason: 'The limiter takes a little less, so the loud bars keep their punch.', goal: 'true peak of the mix, down', trackIds: [], pluginIds: [limiter.id], clipIds: [] },
    };
    try {
      await tell(atWork);
      await until('the buttons', buttons, (all) => all[0] === 'Stop');
      expect(await buttons()).toEqual(['Stop']);
      await expect(next()).resolves.toBe('Master is under way. Its edits are listed as they are made.');
      await expect(status()).resolves.toMatch(/^Master \u00b7 turn 2 of \d+ \u00b7 [\d,]+ tokens$/);
      // The track that holds the device has the mark in the timeline, is the one picked (Follow AI), and its card has it
      await expect(page.locator('.c-tr.is-now .c-tr-name').allInnerTexts()).resolves.toEqual(['Master']);
      await until('the device at work', () => page.locator('.w-detail .c-card.is-now .c-card-title').allInnerTexts(), (titles) => titles.join() === 'Limiter');
      await expect(page.locator('[data-gk="working"] .c-act-reason').innerText()).resolves.toBe(atWork.working!.reason);
      await stillTimes(page, '.c-act-time');
      await looksAsKept(page, 'agent-running', '.w-agent');
      await looksAsKept(page, 'agent-running-timeline', '.w-tl');

      // Between two edits the AI thinks: how long is counted up, so that a long thought is not taken for a hang
      await tell({ ...atWork, working: null, since: new Date(Date.now() - 65_000).toISOString() });
      const first = await until('the time it has been thinking', status, (line) => /\u00b7 thinking 1:0\d$/.test(line));
      await until('the time to go on', status, (line) => /\u00b7 thinking 1:\d\d$/.test(line) && line !== first);

      // Stop lets the edit under way end. Until the run has ended, the button and the line say that it was pressed.
      await tell(atWork);
      await until('the edit under way', buttons, (all) => all[0] === 'Stop');
      await button('Stop').click();
      await until('the button to say so', buttons, (all) => all[0] === 'Stopping (off)');
      await expect(status()).resolves.toMatch(/^Master \u00b7 stops after this edit \u00b7 [\d,]+ tokens$/);
      await looksAsKept(page, 'agent-stopping', '.ag-foot');
    } finally {
      await tell(real);
    }
    // The run has ended: nothing is stopping any more
    await until('the buttons as they were', buttons, (all) => !all.some((one) => one.startsWith('Stop')));
    expect(running.pageErrors).toEqual([]);
  }, 120000);
});
