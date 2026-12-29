// The stages one after another, against the real engine and with a scripted model: both modes, approval, feedback,
// a question, stop and resume, a plan limit, going back, and a project that is opened again.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { Director, presets, type Progress, type Stage } from '../src/index.ts';
import { makeSong, masterByTheBook, user, type Song } from './song.ts';

describe.skipIf(!engineProgram)('the stages, one after another', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;
  let runs: string;
  let n = 0;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const track = async (id: string) => (await project()).tracks.find((one) => one.id === id)!;
  const statuses = (progress: Progress): string => progress.stages.map((one) => `${one.stage} ${one.status}`).join(', ');
  const quieter = (trackId: string, volumeDb: number, reason: string) => ({
    name: 'edit_mix',
    input: { reason, goal: { measure: 'integrated_lufs', of: trackId, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId, volumeDb } }] },
  });
  const finish = (summary: string) => ({ name: 'finish_stage', input: { summary, needs_ear: ['Whether the balance is what you want.'] } });
  /** What a model does in each stage, by the book. */
  const byTheBook = (stage: Stage): FakeScript => {
    if (stage === 'prepare') return [{ calls: [{ name: 'measure', input: { what: 'mix' } }] }, { calls: [quieter(song.bass, -14, 'The bass is brought in line with the others.')] }, { calls: [finish('The bass was turned down 2 dB. The mix peaks well under -3 dBTP.')] }];
    if (stage === 'mix') return [{ calls: [quieter(song.guitar, -18, 'The guitar comes down so that the voice is heard.')] }, { calls: [finish('The guitar was turned down 6 dB, so it covers the voice less.')] }];
    return masterByTheBook(song.master, presets.streaming);
  };
  /** The prompt a run was given, by the file it left: the newest run of a stage. */
  const promptOf = (stage: Stage): string => {
    const file = readdirSync(runs).filter((name) => name.includes(` ${stage} `)).sort().at(-1)!;
    return JSON.parse(readFileSync(join(runs, file), 'utf8')).sent.prompt;
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-stages-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
  });

  // A song of its own for every test
  beforeEach(async () => {
    n += 1;
    song = await makeSong(client, scratch, `Song ${n}`);
    runs = join(scratch, `Song ${n}`, 'runs');
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('staged: each stage waits for approval; feedback runs it again; a checkpoint is left after every stage', async () => {
    const seen: string[] = [];
    let mixRuns = 0;
    const director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      onChange: (progress) => {
        const now = statuses(progress);
        if (seen.at(-1) !== now) seen.push(now);
      },
      script: (stage, run) => {
        if (stage === 'mix') mixRuns = run;
        if (stage === 'mix' && run === 2) {
          const louder = { name: 'edit_mix', input: { reason: 'The bass comes up, as asked.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'up' }, commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb: -11 } }] } };
          return [{ calls: [louder] }, { calls: [finish('The bass is 3 dB up again, as you asked.')] }];
        }
        return byTheBook(stage);
      },
    });
    expect(statuses(director.progress)).toBe('prepare todo, arrange skipped, mix todo, master todo');
    expect(director.progress.started).toBe(false);

    director.start();
    await director.settled();
    let now = director.progress;
    expect(statuses(now)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
    expect(now.stages[0]).toMatchObject({ summary: 'The bass was turned down 2 dB. The mix peaks well under -3 dBTP.', needsEar: ['Whether the balance is what you want.'], runs: 1, turns: 3 });
    expect(now.stages[0]!.actions).toHaveLength(1);
    expect(now.chat.at(-1)).toMatchObject({ from: 'agent', kind: 'summary', stage: 'prepare', words: 'The bass was turned down 2 dB. The mix peaks well under -3 dBTP.' });
    // Nothing goes on by itself
    director.start();
    expect(director.busy).toBe(false);

    director.approve();
    await director.settled();
    now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix waiting, master todo');
    expect((await track(song.guitar)).volumeDb).toBe(-18);

    // Words in place of approval: the same stage runs again, and is told them and what it did before
    director.say('The bass is too quiet now.');
    await director.settled();
    now = director.progress;
    expect(mixRuns).toBe(2);
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix waiting, master todo');
    expect(promptOf('mix')).toContain('The user says, and this outranks your own goals:\n"The bass is too quiet now."');
    expect(promptOf('mix')).toContain('1. Kept: The guitar comes down so that the voice is heard.');
    expect(now.stages[2]!.actions.map((action) => action.reason)).toEqual(['The guitar comes down so that the voice is heard.', 'The bass comes up, as asked.']);
    expect(now.stages[2]).toMatchObject({ runs: 2, summary: 'The bass is 3 dB up again, as you asked.' });
    expect((await track(song.bass)).volumeDb).toBe(-11);

    director.approve();
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare done, arrange skipped, mix done, master waiting');
    director.approve();
    await director.settled();
    now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix done, master done');
    expect(director.current).toBeNull();

    expect((await project()).checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare', 'After Mix', 'After Mix', 'After Master']);
    expect(seen).toEqual([
      'prepare running, arrange skipped, mix todo, master todo',
      'prepare waiting, arrange skipped, mix todo, master todo',
      'prepare done, arrange skipped, mix running, master todo',
      'prepare done, arrange skipped, mix waiting, master todo',
      'prepare done, arrange skipped, mix running, master todo',
      'prepare done, arrange skipped, mix waiting, master todo',
      'prepare done, arrange skipped, mix done, master running',
      'prepare done, arrange skipped, mix done, master waiting',
      'prepare done, arrange skipped, mix done, master done',
    ]);
    // Said after everything is done: the last stage is opened again
    director.say('A touch quieter overall, please.');
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare done, arrange skipped, mix done, master waiting');
    expect(promptOf('master')).toContain('"A touch quieter overall, please."');
  });

  test('just finish it: all stages run without stopping, each with its checkpoint, and the master lands on the target', async () => {
    const director = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
    director.configure({ mode: 'finish', target: presets.dynamic });
    // The scripted master aims for Streaming; the stage is measured against what the user chose
    director.configure({ target: presets.streaming });
    director.start();
    await director.settled();
    const now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix done, master done');
    expect((await project()).checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare', 'After Mix', 'After Master']);
    expect(now.stages[3]!.checks.filter((check) => check.must).map((check) => [check.what, check.ok])).toEqual([
      ['nothing clips', true],
      ['loudness on target', true],
      ['true peak under the ceiling', true],
    ]);
    expect(now.chat.filter((line) => line.kind === 'summary').map((line) => line.stage)).toEqual(['prepare', 'mix', 'master']);
    expect(readdirSync(runs).filter((name) => name.endsWith('.json') && name !== 'progress.json')).toHaveLength(3);
  });

  test('a question waits for its answer, in either mode, and the answer goes to the stage that asked', async () => {
    const director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      script: (stage, run) => (stage === 'prepare' && run === 1 ? [{ calls: [{ name: 'ask_user', input: { question: 'The tempo of the bass file is unsure. Is it 120?', options: ['Yes', 'No'] } }] }] : byTheBook(stage)),
    });
    director.configure({ mode: 'finish' });
    director.start();
    await director.settled();
    let now = director.progress;
    expect(statuses(now)).toBe('prepare question, arrange skipped, mix todo, master todo');
    expect(now.stages[0]).toMatchObject({ question: 'The tempo of the bass file is unsure. Is it 120?', options: ['Yes', 'No'] });
    expect(now.chat.at(-1)).toMatchObject({ from: 'agent', kind: 'question', options: ['Yes', 'No'] });
    // Approve and start do nothing while a question is open
    director.approve();
    director.start();
    expect(director.busy).toBe(false);

    director.say('Yes');
    await director.settled();
    now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix done, master done');
    const first = JSON.parse(readFileSync(join(runs, readdirSync(runs).filter((name) => name.includes(' prepare ')).sort()[1]!), 'utf8')).sent.prompt as string;
    expect(first).toContain('You asked the user: "The tempo of the bass file is unsure. Is it 120?"\nThey answered: "Yes"');
  });

  test('stop pauses the stage after the edit under way; resume takes it up with what was done', async () => {
    let director: Director;
    let stopOnce = true;
    director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      onChange: (progress) => {
        // The user presses Stop while the first edit of the mix is being made
        if (stopOnce && progress.running === 'mix' && progress.working) {
          stopOnce = false;
          director.stop();
        }
      },
      script: (stage, run) => {
        if (stage !== 'mix') return byTheBook(stage);
        if (run === 1) return [{ calls: [quieter(song.guitar, -18, 'The guitar comes down so that the voice is heard.')] }, { calls: [quieter(song.bass, -16, 'This one must not happen.')] }, { calls: [finish('Never reached.')] }];
        return [{ calls: [quieter(song.bass, -13, 'The bass a touch down, after the guitar.')] }, { calls: [finish('Guitar and bass were turned down.')] }];
      },
    });
    director.configure({ mode: 'finish' });
    director.start();
    await director.settled();
    let now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix paused, master todo');
    expect(now.stages[2]!.paused).toEqual({ why: 'stopped', message: 'Stopped. Mix is not finished: 1 edit so far. Everything that was changed is in the activity list and can be undone. Resume to go on from here.' });
    expect(now.stages[2]!.actions.map((action) => [action.reason, action.outcome])).toEqual([['The guitar comes down so that the voice is heard.', 'kept']]);
    expect(now.working).toBeNull();
    expect((await track(song.bass)).volumeDb).toBe(-14); // as Prepare left it
    // Paused is not waiting: there is nothing to approve
    director.approve();
    expect(director.busy).toBe(false);

    director.resume();
    await director.settled();
    now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix done, master done');
    expect(now.stages[2]!.actions.map((action) => action.n)).toEqual([1, 2]);
    expect(promptOf('mix')).toContain('This stage was begun earlier and is taken up again here.');
  });

  test("the plan's limit pauses the stage with words that say so, and nothing is lost", async () => {
    const director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      script: (stage, run) => (stage === 'prepare' && run === 1 ? [{ calls: [quieter(song.bass, -14, 'The bass is brought in line with the others.')] }, { error: 'usage_limit' }] : byTheBook(stage)),
    });
    director.start();
    await director.settled();
    const now = director.progress;
    expect(statuses(now)).toBe('prepare paused, arrange skipped, mix todo, master todo');
    expect(now.stages[0]!.paused).toEqual({ why: 'usage_limit', message: "Your Claude plan's limit was reached. Prepare is paused: 1 edit so far, and nothing is lost. Resume when the limit has reset." });
    expect(now.chat.at(-1)).toMatchObject({ from: 'app', kind: 'paused' });
    expect((await track(song.bass)).volumeDb).toBe(-14);
    // Words while it is paused take it up again, as resume does
    director.say('Go on.');
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
  });

  test('back to before a stage: the project is as it was then, and that stage and the later ones are to do again', async () => {
    const director = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
    director.configure({ mode: 'finish' });
    director.start();
    await director.settled();
    expect((await track(song.master)).plugins).toHaveLength(1);
    expect((await track(song.guitar)).volumeDb).toBe(-18);

    await director.back('mix');
    const now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix todo, master todo');
    expect(now.stages[2]).toMatchObject({ actions: [], summary: null, runs: 0, checkpointId: null });
    expect((await track(song.master)).plugins).toHaveLength(0);
    expect((await track(song.guitar)).volumeDb).toBe(-12);
    expect((await track(song.bass)).volumeDb).toBe(-14); // what Prepare did stands
    expect(now.chat.at(-1)).toMatchObject({ from: 'app', words: 'Back to before Mix. The project is as it was then.' });

    await director.back('prepare');
    expect(statuses(director.progress)).toBe('prepare todo, arrange skipped, mix todo, master todo');
    expect((await track(song.bass)).volumeDb).toBe(-12);
    // …and it can all be done again
    director.start();
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare done, arrange skipped, mix done, master done');
  });

  test('where the work stands is kept with the project, and a project opened again goes on from there', async () => {
    const first = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
    first.configure({ limits: { edits: 12 }, target: presets.loud });
    first.start();
    await first.settled();
    expect(existsSync(join(runs, 'progress.json'))).toBe(true);

    // The app is closed and opened: a new director for the same project
    const again = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
    const now = again.progress;
    expect(statuses(now)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
    expect(now).toMatchObject({ started: true, mode: 'staged', target: presets.loud, limits: { edits: 12, turns: 80, roundsPerGoal: 5 } });
    expect(now.stages[0]!.actions).toHaveLength(1);
    expect(now.chat.map((line) => line.kind)).toEqual(['summary']);
    again.configure({ target: presets.streaming });
    again.approve();
    await again.settled();
    expect(statuses(again.progress)).toBe('prepare done, arrange skipped, mix waiting, master todo');
    // Only one checkpoint from before the AI, however often the app was opened
    expect((await project()).checkpoints.filter((one) => one.name === 'Before the AI')).toHaveLength(1);
  });
});
