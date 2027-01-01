// The AI's work in words, without a window: the status line, the stages of the top bar, what an edit measured,
// and that Claude Code which is not there is said, and stops a start.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { AgentHost, findClaude } from '../src/agent-host.ts';
import type { AgentView, StageView } from '../src/agent-view.ts';
import { approveWords, currentStage, foldWords, inputAsks, levelsShown, measuredLine, nowLine, pointsOf, stagesFor, statusLine } from '../src/window/agent/words.ts';

const dot = ' \u00b7 ';
const stage = (name: StageView['stage'], status: StageView['status'], more: Partial<StageView> = {}): StageView => ({
  stage: name, name: name[0]!.toUpperCase() + name.slice(1), status, edits: 0, kept: 0, turns: 0, tokens: 0, costUsd: null, pausedWhy: null, pausedMessage: null, fromCheckpointId: null, checks: [], ...more,
});
const view = (stages: StageView[], more: Partial<AgentView> = {}): AgentView => ({
  open: true, started: true, mode: 'staged', arrangement: 'keep', flair: 'none', arrangementOpen: true, moments: [], momentsOpen: false, tryingAt: null, target: { name: 'Streaming', lufs: -14, ceilingDb: -1 }, targets: [], limits: { edits: 40, turns: 80 }, stages,
  running: stages.find((one) => one.status === 'running')?.stage ?? null, working: null, since: null, turn: 0, chat: [], actions: [], claude: { state: 'ready', who: null, hint: null }, scripted: false, runsOn: { use: 'claude-code', model: 'opus', effort: 'high', hasKey: false, canKeep: false, held: null }, outside: { on: false, address: null, file: null, stage: null }, sounds: { folder: null, scanning: null, scannedAt: null, counts: { riser: 0, downer: 0, impact: 0, sweep: 0, other: 0 }, unread: 0, more: false, version: 0 }, ...more,
});
const notes = (agent: AgentView | null): string[] => stagesFor(agent).map((one) => `${one.name} ${one.state} ${one.note}`);

describe('where the AI\u2019s work stands, in words', () => {
  test('nothing started: the engine\u2019s line stays, and every stage is to come', () => {
    const fresh = view([stage('prepare', 'todo'), stage('arrange', 'skipped'), stage('mix', 'todo'), stage('master', 'todo')], { started: false });
    expect(statusLine(fresh)).toBeNull();
    expect(inputAsks(fresh)).toBeNull();
    expect(notes(fresh)).toEqual(['Prepare todo to come', 'Arrange todo to come', 'Mix todo to come', 'Master todo to come']);
    expect(notes(null)).toEqual(['Prepare todo to come', 'Arrange todo to come', 'Mix todo to come', 'Master todo to come']);
  });

  test('a stage at work: its turn of the turns, its tokens, the edit it is at', () => {
    const agent = view([stage('prepare', 'done', { turns: 9, tokens: 14300 }), stage('arrange', 'skipped'), stage('mix', 'running', { edits: 5, tokens: 41200 }), stage('master', 'todo')], { turn: 23, working: { reason: '', goal: '', trackIds: [], pluginIds: [], clipIds: [] } });
    expect(statusLine(agent)).toBe(`Mix${dot}turn 23 of 80${dot}41,200 tokens`);
    // On an API key there is a bill, and the line says about what it comes to. On a plan there is none, and no money is shown.
    const billed = view([stage('prepare', 'done', { turns: 9, tokens: 14300, costUsd: 0.2 }), stage('arrange', 'skipped'), stage('mix', 'running', { edits: 5, tokens: 41200, costUsd: 1.234 }), stage('master', 'todo')], { turn: 23 });
    expect(statusLine(billed)).toBe(`Mix${dot}turn 23 of 80${dot}41,200 tokens${dot}about $1.23`);
    const done = view([stage('prepare', 'done', { turns: 9, tokens: 14300, costUsd: 0.2 }), stage('arrange', 'skipped'), stage('mix', 'done', { turns: 30, tokens: 41200 }), stage('master', 'done', { turns: 4, tokens: 500, costUsd: 0.05 })]);
    expect(statusLine(done)).toBe(`Done${dot}43 turns${dot}56,000 tokens${dot}about $0.25`);
    expect(notes(agent)).toEqual(['Prepare kept kept', 'Arrange kept kept as it was', 'Mix now edit 6 of 40', 'Master todo to come']);
    expect(inputAsks(agent)).toBe('Say something to the AI');
  });

  test('a stage at work says how long the AI has been thinking, or an edit going, and that it is stopping', () => {
    const stages = [stage('prepare', 'done'), stage('arrange', 'skipped'), stage('mix', 'running', { edits: 5, tokens: 41200 }), stage('master', 'todo')];
    const since = '2026-05-01T10:00:00.000Z';
    const nowMs = Date.parse(since) + 72_400;
    const thinking = view(stages, { turn: 3, since });
    expect(statusLine(thinking, { nowMs })).toBe(`Mix${dot}turn 3 of 80${dot}41,200 tokens${dot}thinking 1:12`);
    const editing = view(stages, { turn: 3, since, working: { reason: '', goal: '', trackIds: [], pluginIds: [], clipIds: [] } });
    expect(statusLine(editing, { nowMs: Date.parse(since) + 5_000 })).toBe(`Mix${dot}turn 3 of 80${dot}41,200 tokens${dot}editing 0:05`);
    // Without a time to count from, or a time now, nothing is said of it
    expect(statusLine(view(stages, { turn: 3 }), { nowMs })).toBe(`Mix${dot}turn 3 of 80${dot}41,200 tokens`);
    // Stop was pressed: the edit under way is seen through first
    expect(statusLine(editing, { nowMs, stopping: true })).toBe(`Mix${dot}stops after this edit${dot}41,200 tokens`);
    expect(statusLine(thinking, { nowMs, stopping: true })).toBe(`Mix${dot}stopping${dot}41,200 tokens`);
  });

  test('approving says what it sets going: the next stage that is not left out, and nothing after the last', () => {
    const agent = view([stage('prepare', 'waiting'), stage('arrange', 'skipped'), stage('mix', 'todo'), stage('master', 'todo')]);
    expect(approveWords(agent, agent.stages[0]!)).toBe('Approve, start Mix');
    const withArrange = view([stage('prepare', 'waiting'), stage('arrange', 'todo'), stage('mix', 'todo'), stage('master', 'todo')]);
    expect(approveWords(withArrange, withArrange.stages[0]!)).toBe('Approve, start Arrange');
    const mix = view([stage('prepare', 'done'), stage('arrange', 'skipped'), stage('mix', 'waiting'), stage('master', 'todo')]);
    expect(approveWords(mix, mix.stages[2]!)).toBe('Approve, start Master');
    const last = view([stage('prepare', 'done'), stage('arrange', 'skipped'), stage('mix', 'done'), stage('master', 'waiting')]);
    expect(approveWords(last, last.stages[3]!)).toBe('Approve master');
  });

  test('finished and waiting, a question, paused, the plan\u2019s limit, ready for the next, and done', () => {
    const before = [stage('prepare', 'done', { turns: 9, tokens: 14300 }), stage('arrange', 'skipped')];
    const waiting = view([...before, stage('mix', 'waiting', { turns: 61, tokens: 118900 }), stage('master', 'todo')]);
    expect(statusLine(waiting)).toBe(`Mix${dot}finished in 61 turns${dot}118,900 tokens`);
    expect(notes(waiting)[2]).toBe('Mix waiting your turn');
    expect(inputAsks(waiting)).toBe('Say what to change');

    const asked = view([...before, stage('mix', 'question', { tokens: 900 }), stage('master', 'todo')]);
    expect(statusLine(asked)).toBe(`Mix${dot}asks you something${dot}900 tokens`);
    expect(notes(asked)[2]).toBe('Mix waiting asks you');

    const paused = view([...before, stage('mix', 'paused', { edits: 6, tokens: 41200, pausedWhy: 'stopped' }), stage('master', 'todo')]);
    expect(statusLine(paused)).toBe(`Mix${dot}paused at edit 6 of 40${dot}41,200 tokens`);
    expect(notes(paused)[2]).toBe('Mix paused paused at edit 6');
    expect(notes(view([...before, stage('mix', 'paused', { pausedWhy: 'usage_limit' }), stage('master', 'todo')]))[2]).toBe('Mix paused plan limit');
    expect(notes(view([...before, stage('mix', 'paused', { pausedWhy: 'failed' }), stage('master', 'todo')]))[2]).toBe('Mix failed stopped');

    const ready = view([...before, stage('mix', 'todo'), stage('master', 'todo')]);
    expect(statusLine(ready)).toBe(`Ready${dot}Prepare took 9 turns${dot}14,300 tokens`);
    expect(notes(ready).slice(2)).toEqual(['Mix todo next', 'Master todo to come']);
    expect(currentStage(ready)?.stage).toBe('mix');

    const all = view([...before, stage('mix', 'done', { turns: 61, tokens: 118900 }), stage('master', 'done', { turns: 1, tokens: 800 })]);
    expect(statusLine(all)).toBe(`Done${dot}71 turns${dot}134,000 tokens`);
    expect(currentStage(all)).toBeNull();
    expect(inputAsks(all)).toBe('Say what to change');
  });

  test('the line on top of the panel: where the work stands and what to do now', () => {
    const rest = [stage('mix', 'todo'), stage('master', 'todo')];
    const fresh = view([stage('prepare', 'todo'), stage('arrange', 'skipped'), ...rest], { started: false });
    expect(nowLine(fresh, { hasBrief: false })).toBe('Listen to what came in. Mark tracks the AI should leave alone. Then write the brief.');
    expect(nowLine(fresh, { hasBrief: true })).toBe('The brief is written. Start when you are ready.');
    const at = (status: StageView['status'], more: Partial<StageView> = {}): AgentView => view([stage('prepare', 'done'), stage('arrange', 'skipped'), stage('mix', status, more), stage('master', 'todo')]);
    expect(nowLine(at('running'), { hasBrief: true })).toBe('Mix is under way. Its edits are listed as they are made.');
    expect(nowLine(at('running'), { hasBrief: true, stopping: true })).toBe('Mix stops after the edit under way.');
    expect(nowLine(at('waiting'), { hasBrief: true })).toBe('Mix is done. Listen, then approve.');
    expect(nowLine(at('question'), { hasBrief: true })).toBe('Mix has a question for you. Answer it below.');
    expect(nowLine(at('paused', { pausedWhy: 'stopped' }), { hasBrief: true })).toBe('Mix is paused. Listen to what is done so far, then resume.');
    expect(nowLine(at('paused', { pausedWhy: 'usage_limit' }), { hasBrief: true })).toBe('Mix is paused: your Claude plan reached its limit.');
    expect(nowLine(at('paused', { pausedWhy: 'limit' }), { hasBrief: true })).toBe('Mix is paused: it used the edits or turns it may.');
    expect(nowLine(at('paused', { pausedWhy: 'failed' }), { hasBrief: true })).toBe('Mix stopped. Why is said below.');
    expect(nowLine(at('todo'), { hasBrief: true })).toBe('Prepare is approved. Mix is next.');
    expect(nowLine(view([stage('prepare', 'done'), stage('arrange', 'skipped'), stage('mix', 'done'), stage('master', 'done')]), { hasBrief: true })).toBe('Every stage is done. Listen, then export.');
  });

  test('a finished stage in one line: its edits, those taken back, and the moments that stand', () => {
    expect(foldWords(23, 1)).toBe('23 edits kept, 1 reverted');
    expect(foldWords(1, 0)).toBe('1 edit kept');
    expect(foldWords(0, 0)).toBe('no edits');
    expect(foldWords(0, 0, 2)).toBe('no edits, 2 moments');
    expect(foldWords(4, 2, 1)).toBe('4 edits kept, 2 reverted, 1 moment');
  });

  test('the checks of a stage are shown with one decimal and a real minus sign for every level, and nothing else is touched', () => {
    expect(levelsShown('True peak of the mix -12.00 dBTP; it should be at or below -3 dBTP.')).toBe('True peak of the mix \u221212.0 dBTP; it should be at or below \u22123.0 dBTP.');
    expect(levelsShown('Integrated loudness -14.23 LUFS; the target is -14 LUFS, within 0.5.')).toBe('Integrated loudness \u221214.2 LUFS; the target is \u221214.0 LUFS, within 0.5.');
    expect(levelsShown('Summed to mono, the most that is lost in any band is -0.04 dB, around 250 Hz.')).toBe('Summed to mono, the most that is lost in any band is 0.0 dB, around 250 Hz.');
    expect(levelsShown('3 sections hold bars 1 to 24, without a gap. \u22126.5 dB between 2-4 kHz.')).toBe('3 sections hold bars 1 to 24, without a gap. \u22126.5 dB between 2-4 kHz.');
  });

  test('what an edit measured, and that it was taken back when it was worse', () => {
    expect(measuredLine({ step: 4, stage: 'mix', goal: 'how much "Voice" is covered by "Guitar"', before: 0.62, after: 0.41, outcome: 'kept' })).toBe('How much "Voice" is covered by "Guitar": 0.62 before, 0.41 after');
    expect(measuredLine({ step: 5, stage: 'mix', goal: 'the true peak of the mix', before: -6.5, after: -3, outcome: 'reverted' })).toBe('The true peak of the mix: \u22126.5 before, \u22123.0 after. Worse, so it was reverted.');
    expect(measuredLine({ step: 6, stage: 'mix', goal: 'the loudness of the mix', before: null, after: -14, outcome: 'kept' })).toBe('The loudness of the mix: not measured before, \u221214.0 after');
    expect(measuredLine({ step: 7, stage: 'prepare', goal: 'how many problems are found (clipping, hum, DC offset, silence, polarity) of the mix', before: 3, after: 1, outcome: 'kept' })).toMatch(/: 3 before, 1 after$/);
  });
});

describe('Claude Code that is not there', () => {
  const folder = mkdtempSync(join(tmpdir(), 'gk-agent-host-'));
  afterAll(() => {
    delete process.env.GK_CLAUDE_COMMAND;
    rmSync(folder, { recursive: true, force: true });
  });

  test('a command that is named and not there is not found, and nothing else is tried in its place', () => {
    expect(findClaude({ GK_CLAUDE_COMMAND: join(folder, 'no-such-claude') })).toBeNull();
    expect(findClaude({ GK_CLAUDE_COMMAND: process.execPath })).toBe(process.execPath);
  });

  test('a start is held, the window is told what to do, and no run begins', async () => {
    process.env.GK_CLAUDE_COMMAND = join(folder, 'no-such-claude');
    const asked: string[] = [];
    const views: AgentView[] = [];
    const host = new AgentHost({ engine: { command: async (name) => void asked.push(name) as never }, changed: (now) => views.push(now) });
    expect(host.view.open).toBe(false);
    host.project(join(folder, 'Song'));
    expect(host.view).toMatchObject({ open: true, started: false, scripted: false, claude: { state: 'unknown' } });
    expect(host.view.stages.map((one) => `${one.stage} ${one.status}`)).toEqual(['prepare todo', 'arrange skipped', 'mix todo', 'master todo']);

    await host.act({ do: 'start' });
    expect(host.view.claude.state).toBe('missing');
    expect(host.view.claude.hint).toBe('Install Claude Code (claude.com/claude-code), then check again.');
    expect(host.view).toMatchObject({ started: false, running: null });
    // The engine was asked what the project holds, and nothing else: no run began
    expect(asked).toEqual(['project.getState']);

    // What the window may set, and what it may not: numbers are held within what a run can be
    await host.act({ do: 'configure', mode: 'finish', target: 'Loud' });
    await host.act({ do: 'limits', edits: 100000, turns: 1 });
    expect(host.view).toMatchObject({ mode: 'finish', target: { name: 'Loud', lufs: -9, ceilingDb: -1 }, limits: { edits: 200, turns: 5 } });
    // The arrangement: built anew, there is an Arrange stage; kept, there is none
    expect(host.view).toMatchObject({ arrangement: 'keep', arrangementOpen: true });
    await host.act({ do: 'configure', arrangement: 'new' });
    expect(host.view.stages.map((one) => `${one.stage} ${one.status}`)).toEqual(['prepare todo', 'arrange todo', 'mix todo', 'master todo']);
    await host.act({ do: 'configure', arrangement: 'sideways' });
    expect(host.view.arrangement).toBe('new');
    // Flair: a little with an arrangement the AI makes, the user's to pick, and none again with the arrangement kept
    expect(host.view.flair).toBe('little');
    await host.act({ do: 'configure', flair: 'plenty' });
    expect(host.view.flair).toBe('plenty');
    await host.act({ do: 'configure', flair: 'lots' });
    expect(host.view.flair).toBe('plenty');
    await host.act({ do: 'configure', arrangement: 'keep' });
    expect(host.view.stages[1]).toMatchObject({ stage: 'arrange', status: 'skipped' });
    // With the arrangement kept, flair is the moments alone: Arrange runs for them
    expect(host.view).toMatchObject({ flair: 'none', moments: [], momentsOpen: false, tryingAt: null });
    await host.act({ do: 'configure', flair: 'little' });
    expect(host.view.stages[1]).toMatchObject({ stage: 'arrange', status: 'todo' });
    await host.act({ do: 'moment', id: 'mom_000000000000', what: 'keep' });
    await host.act({ do: 'moment', id: 'mom_000000000000', what: 'sideways' });
    await host.act({ do: 'configure', flair: 'none' });
    expect(host.view.stages[1]).toMatchObject({ stage: 'arrange', status: 'skipped' });

    // A project with variants and nothing on the timeline starts out with a new arrangement
    const empty = { project: { tracks: [{ clips: [] }], parts: [{ variants: [{}] }] } };
    const other = new AgentHost({ engine: { command: async () => empty as never }, changed: () => undefined });
    other.project(join(folder, 'From slots'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(other.view).toMatchObject({ arrangement: 'new' });
    expect(other.view.stages[1]).toMatchObject({ stage: 'arrange', status: 'todo' });
    await other.shutdown();
    await host.act({ do: 'configure', target: 'Custom', lufs: -11.26, ceilingDb: 3 });
    expect(host.view.target).toEqual({ name: 'Custom', lufs: -11.3, ceilingDb: 0 });
    await host.act({ do: 'configure', target: 'No such target', mode: 'anything' });
    expect(host.view).toMatchObject({ mode: 'finish', target: { name: 'Custom' } });
    // Not an action at all
    await host.act('start');
    await host.act({ do: 'run', command: 'project.create' });
    // The engine was asked what the project holds, and nothing else: no run began
    expect(asked).toEqual(['project.getState']);
  });

  test('a start whose project was left while Claude Code was looked for begins nothing: not on the project that was left, not on the one that is open', async () => {
    // A stand-in for the `claude` command that says it is signed in. Made up: nobody is asked.
    const said = '{"loggedIn":true,"email":"someone@example.com"}';
    const claude = join(folder, process.platform === 'win32' ? 'claude-stand-in.cmd' : 'claude-stand-in');
    writeFileSync(claude, process.platform === 'win32' ? `@echo ${said}\r\n` : `#!/bin/sh\necho '${said}'\n`, { mode: 0o755 });
    process.env.GK_CLAUDE_COMMAND = claude;
    const asked: string[] = [];
    const host = new AgentHost({ engine: { command: async (name) => void asked.push(name) as never }, changed: () => undefined });
    host.project(join(folder, 'First song'));
    // Start is pressed, and while the command is asked who is signed in, another project is opened
    const starting = host.act({ do: 'start' });
    expect(host.view.claude.state).toBe('checking');
    host.project(join(folder, 'Second song'));
    await starting;
    expect(host.view.claude).toMatchObject({ state: 'ready', who: 'someone@example.com' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The engine was asked what each project holds, and nothing else: no run began on either
    expect(asked).toEqual(['project.getState', 'project.getState']);
    expect(host.view).toMatchObject({ open: true, started: false, running: null });
    await host.shutdown();
  });

  test('the door for an AI from outside is closed until the user opens it, and its token is in the file only', async () => {
    const data = join(folder, 'app data');
    const views: AgentView[] = [];
    const host = new AgentHost({ engine: { command: async () => ({}) as never }, changed: (now) => views.push(now), userData: data, version: '9.9.9' });
    expect(host.view.outside).toEqual({ on: false, address: null, file: null, stage: null });
    expect(existsSync(join(data, 'mcp.json'))).toBe(false);

    await host.act({ do: 'outside', on: true });
    const { outside } = host.view;
    expect(outside).toMatchObject({ on: true, file: join(data, 'mcp.json'), stage: null });
    const kept = JSON.parse(readFileSync(outside.file!, 'utf8')) as { url: string; token: string };
    expect(kept.url).toBe(outside.address);
    expect(kept.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(kept.token).toMatch(/^[0-9a-f]{64}$/);
    // Windows keeps a file in the user's own folder to that user by other means than these bits
    if (process.platform !== 'win32') expect(statSync(outside.file!).mode & 0o777).toBe(0o600);
    // The window is told that the door is open and where the file is, never the token
    expect(JSON.stringify(views)).not.toContain(kept.token);

    const ask = (token: string): Promise<Response> =>
      fetch(kept.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect((await ask('not the token')).status).toBe(401);
    const listed = await ask(kept.token);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((one) => one.name)).toContain('begin_stage');

    // Closed again: the file is gone and nothing answers. Opened anew, the token is another.
    await host.act({ do: 'outside', on: false });
    expect(host.view.outside.on).toBe(false);
    expect(existsSync(join(data, 'mcp.json'))).toBe(false);
    await expect(ask(kept.token)).rejects.toThrow();
    await host.act({ do: 'outside', on: true });
    expect((JSON.parse(readFileSync(join(data, 'mcp.json'), 'utf8')) as { token: string }).token).not.toBe(kept.token);
    await host.shutdown();
    expect(existsSync(join(data, 'mcp.json'))).toBe(false);
  });

  test('an API key is kept by the keychain, shown nowhere, and handed only to the client of a run', async () => {
    const data = join(folder, 'key data');
    const key = 'made-up-key-0123456789';
    // A stand-in for the system's keychain: what it gives back is not the text it was given
    const secrets = { available: () => true, encrypt: (text: string) => Buffer.from(text, 'utf8').reverse(), decrypt: (kept: Buffer) => Buffer.from(kept).reverse().toString('utf8') };
    const handed: string[] = [];
    const views: AgentView[] = [];
    const make = (): AgentHost =>
      new AgentHost({
        engine: { command: async (name) => (name === 'history.checkpoint' ? { checkpoint: { id: 'chk_000000000000' } } : {}) as never },
        changed: (now) => views.push(now),
        userData: data,
        secrets,
        makeClient: (apiKey) => {
          handed.push(apiKey);
          throw new Error('No calls are made in a test.');
        },
      });
    const host = make();
    host.project(join(folder, 'Keyed song'));
    expect(host.view.runsOn).toEqual({ use: 'claude-code', model: 'fable', effort: 'high', hasKey: false, canKeep: true, held: null });

    // The API key is chosen and none is kept: a start is held, and says why
    await host.act({ do: 'runs-on', use: 'api' });
    await host.act({ do: 'runs-on', use: 'something else' });
    await host.act({ do: 'start' });
    expect(host.view.runsOn).toMatchObject({ use: 'api', hasKey: false });
    expect(host.view.runsOn.held).toContain('none is saved');
    expect(host.view.started).toBe(false);
    expect(host.view.claude.state).toBe('unknown');

    // What is no key is not kept; a key is, and not as it was typed
    await host.act({ do: 'api-key', key: 'short' });
    await host.act({ do: 'api-key', key: 'two words here' });
    expect(host.view.runsOn.hasKey).toBe(false);
    await host.act({ do: 'api-key', key: `  ${key}\n` });
    expect(host.view.runsOn).toMatchObject({ hasKey: true, held: null });
    expect(readFileSync(join(data, 'api-key')).toString('latin1')).not.toContain(key);
    if (process.platform !== 'win32') expect(statSync(join(data, 'api-key')).mode & 0o777).toBe(0o600);
    expect(JSON.stringify(views)).not.toContain(key);

    // A run begins, and the key goes to the client's maker and nowhere else
    await host.act({ do: 'start' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(handed).toEqual([key]);
    // (The stand-in makes no client: the stage says so and is paused, and nothing is lost)
    expect(host.view.stages[0]).toMatchObject({ stage: 'prepare', status: 'paused', pausedWhy: 'failed' });
    expect(host.view.stages[0]!.pausedMessage).toContain('No calls are made in a test.');
    expect(JSON.stringify(views)).not.toContain(key);
    expect(JSON.stringify(host.view)).not.toContain(key);
    await host.shutdown();

    // The choice is remembered by the next start of the app; the key can be taken away
    const again = make();
    expect(again.view.runsOn).toMatchObject({ use: 'api', hasKey: true });
    await again.act({ do: 'api-key-clear' });
    expect(again.view.runsOn.hasKey).toBe(false);
    expect(existsSync(join(data, 'api-key'))).toBe(false);
    await again.act({ do: 'runs-on', use: 'claude-code' });
    expect(make().view.runsOn.use).toBe('claude-code');

    // Without a keychain nothing is kept
    const bare = new AgentHost({ engine: { command: async () => ({}) as never }, changed: () => undefined, userData: join(folder, 'bare'), secrets: { ...secrets, available: () => false } });
    await bare.act({ do: 'api-key', key });
    expect(bare.view.runsOn).toMatchObject({ hasKey: false, canKeep: false });
    expect(existsSync(join(folder, 'bare', 'api-key'))).toBe(false);
  });

});

describe('what the AI wrote, as the panel shows it', () => {
  test('lines that begin with a mark are a list; the lines of a paragraph are one paragraph', () => {
    expect(pointsOf('- The bass is 2 dB down.\n- The voice has a high-pass at 90 Hz.\n* Nothing else.')).toEqual([{ list: true, lines: ['The bass is 2 dB down.', 'The voice has a high-pass at 90 Hz.', 'Nothing else.'] }]);
    expect(pointsOf('Two things:\n1. the bass\n2) the voice\n\nThe rest is\nas it was.')).toEqual([
      { list: false, lines: ['Two things:'] },
      { list: true, lines: ['the bass', 'the voice'] },
      { list: false, lines: ['The rest is as it was.'] },
    ]);
    expect(pointsOf('The bass was turned down 2 dB. There is room left for the master.')).toEqual([{ list: false, lines: ['The bass was turned down 2 dB. There is room left for the master.'] }]);
    expect(pointsOf('  \n')).toEqual([]);
  });

  test('a long paragraph of an older run is taken apart into its sentences, and a number with a point in it is not', () => {
    const long = 'The bass was turned down by 2.5 dB so that the kick is heard under it. The voice got a high-pass at 90 Hz, which takes the rumble of the room away. "Pad" was left as it is, as you asked. Nothing else was changed in this stage, and there is room left for the master.';
    expect(long.length).toBeGreaterThan(220);
    expect(pointsOf(long)).toEqual([
      {
        list: true,
        lines: ['The bass was turned down by 2.5 dB so that the kick is heard under it.', 'The voice got a high-pass at 90 Hz, which takes the rumble of the room away.', '"Pad" was left as it is, as you asked.', 'Nothing else was changed in this stage, and there is room left for the master.'],
      },
    ]);
    // Long, but two sentences: it stays a paragraph
    const two = `${'The bass and the kick and the voice and the pad and the guitar were all left where they were, '.repeat(3)}as asked. Nothing changed.`;
    expect(pointsOf(two)).toEqual([{ list: false, lines: [two] }]);
  });
});
