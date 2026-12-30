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
  const buttons = (): Promise<string[]> => page.locator('.ag-btns .c-btn').evaluateAll((all) => all.map((one) => `${one.textContent}${one.classList.contains('is-disabled') ? ' (off)' : ''}`));
  const button = (words: string) => page.locator('.ag-btns .c-btn', { hasText: words });
  const statusIs = (what: string, wanted: RegExp): Promise<string> => until(what, status, (line) => wanted.test(line), 90000);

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
    expect(await buttons()).toEqual(['Compare A/B (off)', 'Start with Prepare']);
    await expect(page.locator('.ag-brief .c-btn').innerText()).resolves.toMatch(/^write the brief$/i);
    expect(await status()).toBe('The engine is running.');
    expect(await stages()).toEqual(['1 Prepare to come', '2 Arrange to come', '3 Mix to come', '4 Master to come']);
    await expect(page.locator('[data-gk="say"]').count()).resolves.toBe(0);
  });

  test('the brief: what is written and chosen there is kept, and the run starts from it', async () => {
    await page.locator('.ag-brief .c-btn').click();
    await page.locator('[data-gk="page"][data-at="brief"]').waitFor();
    await expect(page.locator('.c-tag').first().textContent()).resolves.toBe('A scripted model');
    await page.locator('[data-gk="brief-text"] textarea').fill('Close and dry. The voice in front, the bass steady.');
    await page.locator('[data-gk="master-for"]').selectOption('Loud');
    await until('the target', () => page.locator('.cmp-pick .c-in-v').innerText(), (words) => words === `Loud${dot}\u22129 LUFS, \u22121 dBTP`);
    await page.locator('[data-gk="master-for"]').selectOption('Streaming');
    await page.locator('input[aria-label="Edits per stage"]').fill('12');
    // The arrangement: kept unless the user says otherwise
    await page.locator('[data-gk="arrangement"]').getByText('Build a new one').click();
    await until('the arrangement chosen', () => page.locator('[data-gk="arrangement"] .is-on').innerText(), (words) => words.startsWith('Build a new one'));
    await page.locator('[data-gk="arrangement"]').getByText('Keep it').click();
    await until('the arrangement kept', () => page.locator('[data-gk="arrangement"] .is-on').innerText(), (words) => words.startsWith('Keep it'));
    // A track is left as it is from here, as from the timeline
    await page.locator('[data-gk="locks"]').getByRole('switch', { name: 'Voice' }).click();
    await until('the lock', async () => (await track(song.voice)).locked, (locked) => locked);
    await page.locator('[data-gk="locks"]').getByRole('switch', { name: 'Voice' }).click();
    await until('the lock off', async () => (await track(song.voice)).locked, (locked) => !locked);
    await stillTimes(page, '.c-act-time');
    await looksAsKept(page, 'brief', '[data-gk="page"]');

    await page.locator('.c-btn', { hasText: 'Start with Prepare' }).click();
    await page.locator('[data-gk="frame"]').waitFor();
    await statusIs('Prepare to finish', /^Prepare \u00b7 finished in 3 turns \u00b7 [\d,]+ tokens$/);
    expect((await state()).brief).toBe('Close and dry. The voice in front, the bass steady.');
    expect(await stages()).toEqual(['1 Prepare your turn', '2 Arrange kept as it was', '3 Mix to come', '4 Master to come']);
    expect(await buttons()).toEqual(['Compare A/B', 'Approve preparation']);
    expect((await track(song.bass)).volumeDb).toBe(-14);

    // The edit stands in the list as the AI's, with its reason and what it measured
    const edit = page.locator('[data-gk="step"]').last();
    await expect(edit.locator('.c-act-what').innerText()).resolves.toBe(`Bass${dot}volume`);
    await expect(edit.locator('.c-act-reason').innerText()).resolves.toBe('The bass is brought in line with the others.');
    await expect(edit.locator('.c-act-meas').innerText()).resolves.toMatch(/^Integrated loudness in LUFS of "Bass", down: \u2212[\d.]+ before, \u2212[\d.]+ after$/);
    // Where the stage ended, what it says, and what is left to a human ear
    const end = page.locator('[data-gk="stage-end"][data-stage="prepare"]');
    await expect(end.locator('.c-act-what').innerText()).resolves.toBe(`Prepare${dot}1 edit`);
    await expect(end.locator('.c-act-reason').innerText()).resolves.toBe('1 kept, 0 taken back. Measured when it finished:');
    await expect(page.locator('[data-gk="summary"]').last().innerText()).resolves.toBe('The bass was turned down 2 dB. There is room left for the master.');
    await expect(page.locator('[data-gk="needs-ear"] li').allInnerTexts()).resolves.toEqual(['Whether the bass still carries the song.']);
    // What was sent is in the project's runs folder, and the limit that was typed went with it
    expect(readdirSync(runs).filter((name) => name.includes(' prepare '))).toHaveLength(1);
    expect(existsSync(join(runs, 'progress.json'))).toBe(true);
    await stillTimes(page, '.c-act-time');
    await looksAsKept(page, 'agent-waiting', '.w-agent');
  }, 180000);

  test('approve goes on to the next stage; words in place of approval run the stage again', async () => {
    await button('Approve preparation').click();
    await statusIs('Mix to finish', /^Mix \u00b7 finished in 2 turns/);
    expect(await stages()).toEqual(['1 Prepare kept', '2 Arrange kept as it was', '3 Mix your turn', '4 Master to come']);
    expect((await track(song.guitar)).volumeDb).toBe(-18);

    const say = page.locator('[data-gk="say"] input');
    await expect(say.getAttribute('placeholder')).resolves.toBe('Say what to change, or approve the mix');
    await say.fill('The bass is too quiet now.');
    await say.press('Enter');
    await until('the bass up', async () => (await track(song.bass)).volumeDb, (db) => db === -11, 90000);
    await statusIs('Mix to finish again', /^Mix \u00b7 finished in 4 turns/);
    await expect(page.locator('.c-msg').last().innerText()).resolves.toBe('The bass is too quiet now.');
    await expect(page.locator('[data-gk="summary"]').last().innerText()).resolves.toBe('The bass is 3 dB up again, as you asked.');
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

    await button('Approve mix').click();
    await statusIs('Master to finish', /^Master \u00b7 finished in 2 turns/);
    await expect(page.locator('[data-gk="stage-end"][data-stage="master"] .c-act-meas').innerText()).resolves.toMatch(/Integrated loudness \u2212?-?1[34]\.\d\d LUFS; the target is -14 LUFS, within 0\.5\. True peak/);
    await button('Approve master').click();
    await statusIs('all done', /^Done \u00b7 9 turns \u00b7 [\d,]+ tokens$/);
    expect(await stages()).toEqual(['1 Prepare kept', '2 Arrange kept as it was', '3 Mix kept', '4 Master kept']);
    expect(await buttons()).toEqual(['Compare A/B', 'Export']);
    expect((await state()).checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare', 'After Mix', 'After Mix', 'After Master']);

    // Back to before the master: the limiter is gone, and the stage is next again
    await page.locator('[data-gk="stage-end"][data-stage="master"] .c-link', { hasText: 'Go back to before Master' }).click();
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
    expect(await buttons()).toEqual(['Approve master (off)', 'Resume master']);
    expect((await stages())[3]).toBe('4 Master plan limit');
    await expect(status()).resolves.toMatch(/^Master \u00b7 paused at edit 0 of 12/);

    await page.locator('.c-banner .c-btn', { hasText: 'Try again now' }).click();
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

});
