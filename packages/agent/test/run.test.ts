// Whole runs of a stage against the real engine, with a scripted model in place of Claude (KeeperKit's "fake"
// backend): the tools really run, the engine really renders and measures. How a run ends, one way and another, what
// it leaves in the project's runs folder, and how a stage is taken up again.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { presets, runStage, type Session } from '../src/index.ts';
import { hooked, makeSong, masterByTheBook, user, type Song } from './song.ts';

describe.skipIf(!engineProgram)('runs of a stage, with a scripted model', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const track = async (id: string) => (await project()).tracks.find((one) => one.id === id)!;
  const mark = async (): Promise<number> => (await client.command('history.list', { meta: user, limit: 1 })).entries[0]?.seq ?? 0;
  const backTo = async (seq: number): Promise<void> => {
    for (;;) {
      const { entries } = await client.command('history.list', { meta: user, limit: 100 });
      if (!entries.some((entry) => entry.seq > seq && !entry.undone && !/^history\./.test(entry.command))) return;
      await client.command('history.undo', { meta: user });
    }
  };
  const quieter = (trackId: string, volumeDb: number, reason: string) => ({
    name: 'edit_mix',
    input: { reason, goal: { measure: 'integrated_lufs', of: trackId, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId, volumeDb } }] },
  });
  const finish = { name: 'finish_stage', input: { summary: 'The bass and the guitar were turned down. The mix peaks under -3 dBTP.', needs_ear: ['Whether the bass is still strong enough.'] } };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-runs-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    song = await makeSong(client, scratch, 'Runs');
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('a Master stage by the book: a limiter brings the mix to the target, and the run leaves a file that shows what was sent', async () => {
    const start = await mark();
    const target = presets.streaming;
    const script = masterByTheBook(song.master, target);

    const calls: string[] = [];
    const run = await runStage({ engine: client, stage: 'master', backend: 'fake', script, target, runsFolder: join(scratch, 'Runs', 'runs'), onCall: (one) => calls.push(one.tool) });

    expect(run.outcome).toBe('finished');
    expect(run.message).toBe('A limiter on the master brings the mix to the target loudness with its ceiling at -1 dBTP.');
    expect(calls[0]).toBe('measure');
    expect(calls.at(-1)).toBe('finish_stage');
    expect(run.actions.length).toBeGreaterThanOrEqual(1);
    expect(run.actions.every((action) => action.outcome === 'kept' && action.runId === run.runId)).toBe(true);
    expect(run.ended).toMatchObject({ how: 'finished', unfinished: null });
    // Measured by the app when the stage finished, not taken from the model's word
    const checks = (run.ended as { checks: Array<{ what: string; ok: boolean; words: string }> }).checks;
    expect(checks.map((check) => [check.what, check.ok])).toEqual([
      ['nothing clips', true],
      ['loudness on target', true],
      ['true peak under the ceiling', true],
      ['mono holds up', true],
    ]);
    const master = await track(song.master);
    expect(master.plugins.map((plugin) => plugin.type)).toEqual(['limiter']);

    // The file of the run: everything that went to the model and everything that came back, and no sound
    const files = readdirSync(join(scratch, 'Runs', 'runs'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\dT[\\d-]+Z master ${run.runId}\\.json$`));
    expect(run.file).toBe(join(scratch, 'Runs', 'runs', files[0]!));
    const record = JSON.parse(readFileSync(run.file!, 'utf8'));
    expect(record).toMatchObject({ runId: run.runId, stage: 'master', backend: 'fake', outcome: 'finished', prompts: 'v1' });
    expect(record.sent.system).toContain('You cannot hear.');
    expect(record.sent.prompt).toContain('Target: Streaming. Integrated loudness -14 LUFS, within 0.5 LU. True peak at or below -1 dBTP.');
    expect(record.sent.prompt).toContain('The project as it stands:\n"Runs": 120 bpm');
    expect(record.sent.prompt).toMatch(/The mix, measured now:\nThe whole mix, 0:04\.0 long\.\nLoudness: integrated -\d+\.\d LUFS/);
    expect(record.sent.tools.map((tool: { name: string }) => tool.name)).toContain('edit_plugins');
    expect(record.calls.map((one: { tool: string }) => one.tool)).toEqual(calls);
    expect(record.actions).toHaveLength(run.actions.length);
    await backTo(start);
  });

  test('a question ends the run, and its answer starts the next one, which knows what was done', async () => {
    const start = await mark();
    const first = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      script: [{ calls: [quieter(song.bass, -15, 'The bass comes down a little.')] }, { calls: [{ name: 'ask_user', input: { question: 'Is the voice the lead?', options: ['Yes', 'No, the guitar'] } }] }, { calls: [finish] }],
    });
    expect(first.outcome).toBe('question');
    expect(first.message).toBe('Is the voice the lead?');
    expect(first.ended).toEqual({ how: 'question', question: 'Is the voice the lead?', options: ['Yes', 'No, the guitar'] });
    expect(first.actions).toHaveLength(1);

    let prompt = '';
    const second = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      earlier: first.actions,
      asked: 'Is the voice the lead?',
      fromUser: ['Yes.'],
      runsFolder: join(scratch, 'Runs', 'runs-2'),
      script: [{ calls: [{ name: 'get_actions', input: {} }] }, { calls: [quieter(song.guitar, -15, 'The guitar comes down too.')] }, { calls: [finish] }],
    });
    prompt = JSON.parse(readFileSync(second.file!, 'utf8')).sent.prompt;
    expect(prompt).toContain('This stage was begun earlier and is taken up again here.');
    expect(prompt).toMatch(/1\. Kept: The bass comes down a little\. \(integrated loudness in LUFS of "Bass", down: -[\d.]+ before, -[\d.]+ after\)/);
    expect(prompt).toContain('You asked the user: "Is the voice the lead?"\nThey answered: "Yes."');
    expect(second.outcome).toBe('finished');
    // The earlier run's edit is counted on
    expect(second.actions.map((action) => [action.n, action.runId === second.runId])).toEqual([
      [1, false],
      [2, true],
    ]);
    await backTo(start);
  });

  test('stopped in the middle of an edit: that edit is seen through, nothing comes after it, and the stage can be taken up again', async () => {
    const start = await mark();
    const stop = new AbortController();
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      signal: stop.signal,
      // The user presses Stop just as the first edit reaches the project
      onWorking: (working) => {
        if (working) stop.abort();
      },
      script: [{ calls: [quieter(song.bass, -15, 'The bass comes down a little.')] }, { calls: [quieter(song.guitar, -15, 'The guitar comes down too.')] }, { calls: [finish] }],
    });
    expect(run.outcome).toBe('stopped');
    expect(run.message).toBe('Stopped. Mix is not finished: 1 edit so far. Everything that was changed is in the activity list and can be undone. Resume to go on from here.');
    expect(run.ended).toBeNull();
    // Whole: applied and measured, and then kept
    expect(run.actions).toHaveLength(1);
    expect(run.actions[0]).toMatchObject({ outcome: 'kept', reason: 'The bass comes down a little.' });
    expect(run.actions[0]!.after).toBeLessThan(run.actions[0]!.before!);
    expect((await track(song.bass)).volumeDb).toBe(-15);
    expect((await track(song.guitar)).volumeDb).toBe(-12);

    const again = await runStage({ engine: client, stage: 'mix', backend: 'fake', earlier: run.actions, script: [{ calls: [quieter(song.guitar, -15, 'The guitar comes down too.')] }, { calls: [finish] }] });
    expect(again.outcome).toBe('finished');
    expect(again.actions.map((action) => action.reason)).toEqual(['The bass comes down a little.', 'The guitar comes down too.']);
    await backTo(start);
  });

  test('what the user says during a run reaches the model with the next tool result; what came too late is handed back', async () => {
    const start = await mark();
    let session: Session | null = null;
    const seen: string[] = [];
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      onSession: (one) => (session = one),
      onCall: (one) => {
        if (one.tool === 'get_project') session!.say('Keep the bass where it is.');
        if (one.tool === 'finish_stage') session!.say('And one more thing.');
      },
      script: ({ turn, results }) => {
        seen.push(...results.map((result) => result.text));
        if (turn === 0) return { calls: [{ name: 'get_project', input: {} }] };
        if (turn === 1) return { calls: [{ name: 'measure', input: { what: 'mix' } }] };
        if (turn === 2) return { calls: [finish] };
        return null;
      },
    });
    expect(run.outcome).toBe('finished');
    expect(seen[0]).not.toContain('MESSAGE FROM THE USER');
    expect(seen[1]).toMatch(/MESSAGE FROM THE USER, sent while you worked\. It outranks your own goals; act on it first:\n"Keep the bass where it is\."$/);
    expect(run.unheard).toEqual(['And one more thing.']);
    await backTo(start);
  });

  test('two edits in one answer are done in order, each measured by itself', async () => {
    const start = await mark();
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      script: [{ calls: [quieter(song.bass, -15, 'The bass comes down a little.'), quieter(song.guitar, -15, 'The guitar comes down too.')] }, { calls: [finish] }],
    });
    expect(run.outcome).toBe('finished');
    expect(run.actions.map((action) => [action.n, action.reason, action.outcome])).toEqual([
      [1, 'The bass comes down a little.', 'kept'],
      [2, 'The guitar comes down too.', 'kept'],
    ]);
    await backTo(start);
  });

  test('every way a run can end has its own words and a next step', async () => {
    const ends = async (script: FakeScript, limits = {}) => {
      const run = await runStage({ engine: client, stage: 'mix', backend: 'fake', script, limits });
      return [run.outcome, run.message];
    };
    const measure = { calls: [{ name: 'measure', input: { what: 'mix' } }] };

    expect(await ends([measure, { error: 'usage_limit' }])).toEqual(['usage_limit', "Your Claude plan's limit was reached. Mix is paused: 0 edits so far, and nothing is lost. Resume when the limit has reset."]);
    expect(await ends([{ error: 'not_signed_in' }])).toEqual(['not_ready', 'Claude Code is not signed in. Run "claude" in a terminal and sign in there, then start again.']);
    expect(await ends([{ error: 'not_installed' }])).toEqual(['not_ready', 'Claude Code was not found on this computer. Install it, then start again.']);
    expect(await ends([{ error: 'timeout' }])).toEqual(['failed', 'Mix took too long and was ended: 0 edits so far. Resume to go on from here.']);
    expect((await ends([{ error: 'failed', message: 'The process ended with code 3.' }]))[0]).toBe('failed');
    expect(await ends([measure, measure, measure, measure], { turns: 3 })).toEqual(['limit', 'Mix used all of its 3 turns without finishing: 0 edits so far. Resume to give it more.']);
    expect(await ends([measure, { text: 'I think that is all.' }])).toEqual(['failed', 'The model stopped without finishing Mix: 0 edits so far. Resume to go on from here.']);
    expect(await ends([{ stop: 'refusal' }])).toEqual(['failed', 'The model declined to go on. Mix is paused: 0 edits so far. Resume, or say in other words what you want.']);
    expect(await ends([{ stop: 'max_tokens' }])).toEqual(['failed', "The model's answer was cut off. Mix is paused: 0 edits so far. Resume to go on from here."]);
  });

  test('a call that does not fit the tool is turned away before it reaches the engine', async () => {
    const revision = (await project()).revision;
    const texts: string[] = [];
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      onCall: (one) => texts.push(one.text),
      script: [
        // No goal, and a command that is not the tool's
        { calls: [{ name: 'edit_mix', input: { reason: 'The bass comes down a little.', commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb: -15 } }] } }] },
        { calls: [{ name: 'edit_mix', input: { reason: 'Too short', goal: { measure: 'loudness', of: 'mix', direction: 'down' }, commands: [] } }] },
        { calls: [finish] },
      ],
    });
    expect(run.outcome).toBe('finished');
    expect(run.actions).toHaveLength(0);
    expect((await project()).revision).toBe(revision);
    // Only the call that passed the schema reached the tool at all
    expect(texts).toHaveLength(1);
  });

  test('what the user says while the stage is finishing is not lost with the result that no model reads', async () => {
    let session: Session | null = null;
    let finishing = false;
    // The checks of finish_stage measure the whole mix: the user writes while they run
    const engine = hooked(client, (name) => {
      if (finishing && name === 'analyze.mix') session!.say('Keep the bass louder.');
    });
    const texts: string[] = [];
    const run = await runStage({
      engine,
      stage: 'mix',
      backend: 'fake',
      onSession: (one) => (session = one),
      onCall: (one) => texts.push(one.text),
      script: ({ turn }) => {
        if (turn === 0) return { calls: [{ name: 'measure', input: { what: 'mix' } }] };
        if (turn === 1) {
          finishing = true;
          return { calls: [finish] };
        }
        return null;
      },
    });
    expect(run.outcome).toBe('finished');
    expect(texts.at(-1)).toMatch(/^The Mix stage is finished\./);
    expect(texts.at(-1)).not.toContain('MESSAGE FROM THE USER');
    expect(run.unheard).toEqual(['Keep the bass louder.']);
    expect(run.heard).toEqual([]);
  });

  test('the answers of the model are counted from one as they come', async () => {
    const turns: number[] = [];
    const measure = { calls: [{ name: 'measure', input: { what: 'mix' } }] };
    const run = await runStage({ engine: client, stage: 'mix', backend: 'fake', script: [measure, measure, { calls: [finish] }], onTurn: (turn) => turns.push(turn.turns) });
    expect(turns).toEqual([1, 2, 3]);
    expect(run.turns).toBe(3);
  });

  test('the file of a run is there while the run is under way, and shows what was sent up to then', async () => {
    const folder = join(scratch, 'Runs', 'runs-under-way');
    const seen: Array<{ outcome: unknown; ended: unknown; calls: number; prompt: boolean }> = [];
    const run = await runStage({
      engine: client,
      stage: 'mix',
      backend: 'fake',
      runsFolder: folder,
      onCall: () => {
        const files = readdirSync(folder);
        expect(files).toHaveLength(1);
        const record = JSON.parse(readFileSync(join(folder, files[0]!), 'utf8'));
        seen.push({ outcome: record.outcome, ended: record.ended, calls: record.calls.length, prompt: record.sent.prompt.includes('The project as it stands:') });
      },
      script: [{ calls: [{ name: 'get_project', input: {} }] }, { calls: [{ name: 'measure', input: { what: 'mix' } }] }, { calls: [finish] }],
    });
    expect(seen).toEqual([
      { outcome: null, ended: null, calls: 1, prompt: true },
      { outcome: null, ended: null, calls: 2, prompt: true },
      { outcome: null, ended: null, calls: 3, prompt: true },
    ]);
    const record = JSON.parse(readFileSync(run.file!, 'utf8'));
    expect(record).toMatchObject({ outcome: 'finished', turns: 3 });
    expect(record.ended).toMatch(/^\d{4}-/);
    // Written whole each time: nothing half done is left beside it
    expect(readdirSync(folder)).toHaveLength(1);
    expect(existsSync(`${run.file}.part`)).toBe(false);
  });

  test('a run that takes up a stage is told what the user said to the run before it', async () => {
    let prompt = '';
    const taken = async (more: Record<string, unknown>): Promise<string> => {
      const run = await runStage({ engine: client, stage: 'mix', backend: 'fake', runsFolder: join(scratch, 'Runs', 'runs-told'), script: [{ calls: [finish] }], ...more });
      prompt = JSON.parse(readFileSync(run.file!, 'utf8')).sent.prompt;
      return prompt;
    };
    expect(await taken({ toldBefore: ['The bass is too quiet.'], fromUser: ['And the guitar too loud.'] })).toContain(
      'The user said this to the run before this one, which did not finish. It outranks your own goals. Hold what was done so far against it, and do what is still missing:\n"The bass is too quiet."\n\nThe user says, and this outranks your own goals:\n"And the guitar too loud."',
    );
    // The answer to a question that the run before did not live to act on is still the answer
    expect(await taken({ asked: 'Is the voice the lead?', toldBefore: ['Yes.'] })).toContain('You asked the user: "Is the voice the lead?"\nThey answered: "Yes."');
    expect(await taken({})).not.toContain('The user sa');
  });

  describe('on an API key', () => {
    /** A made-up client of the Claude API: it answers what it is told to, one answer for each request, and keeps what it was sent. */
    const apiClient = (answers: Array<unknown[] | Error>) => {
      const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
      let n = 0;
      return {
        requests,
        beta: {
          messages: {
            stream: (request: { messages: Array<{ role: string; content: unknown }> }) => ({
              finalMessage: async () => {
                requests.push(structuredClone(request));
                const answer = answers[n++] ?? [{ type: 'text', text: 'That is all.' }];
                if (answer instanceof Error) throw answer;
                return { model: 'claude-opus-5-5', content: answer, stop_reason: answer.some((block) => (block as { type: string }).type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 10, output_tokens: 5 } };
              },
            }),
          },
        },
      };
    };
    const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });

    test('a key that is refused is said to be the key, not Claude Code', async () => {
      const refused = Object.assign(new Error('invalid x-api-key'), { status: 401 });
      const run = await runStage({ engine: client, stage: 'mix', backend: 'api', client: apiClient([refused]) });
      expect([run.outcome, run.message]).toEqual(['not_ready', 'Anthropic did not accept the API key. Enter a working key in Settings, then start again.']);
    });

    test('what the model sends is checked there too, and nothing is done after the call that finished the stage', async () => {
      const start = await mark();
      const revision = (await project()).revision;
      const bass = (volumeDb: number, direction: string) => ({
        reason: 'The bass comes down a little.',
        goal: { measure: 'integrated_lufs', of: song.bass, direction },
        commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb } }],
      });
      const api = apiClient([
        // A way for the number to go that there is not: without a check it would be kept whatever it did
        [use('a', 'edit_mix', bass(-15, 'lower'))],
        // The stage is finished, and an edit comes after it in the same answer
        [use('b', 'finish_stage', finish.input), use('c', 'edit_mix', bass(-15, 'down'))],
      ]);
      const texts: string[] = [];
      const run = await runStage({ engine: client, stage: 'mix', backend: 'api', client: api, onCall: (one) => texts.push(one.text) });
      expect(run.outcome).toBe('finished');
      expect(texts[0]).toBe('The input does not fit edit_mix: the input.goal.direction should be one of up, down, to. Nothing was done.');
      expect(texts[1]).toMatch(/^The Mix stage is finished\./);
      expect(texts[2]).toBe('The run has ended with finish_stage. Nothing was done.');
      expect(run.actions).toHaveLength(0);
      expect((await project()).revision).toBe(revision);
      expect((await track(song.bass)).volumeDb).toBe(-12);
      await backTo(start);
    });
  });
});
