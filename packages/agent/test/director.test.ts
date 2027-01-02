// The stages one after another, against the real engine and with a scripted model: both modes, approval, feedback,
// a question, stop and resume, a plan limit, going back, and a project that is opened again.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { lastWordsOf } from '../../protocol/src/last-words.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { Director, presets, type Progress, type Stage } from '../src/index.ts';
import { hooked, makeSong, masterByTheBook, user, type Song } from './song.ts';

describe.skipIf(!engineProgram)('the stages, one after another', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;
  let runs: string;
  let n = 0;
  let over = false;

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
    // An engine that goes away in the middle of these tests says how it ended, for whoever reads the failed run
    const { port } = engine;
    void engine.exited.then(async (code) => {
      if (!over) console.log(`The engine went away during the tests of the stages (exit code ${code}). ${await lastWordsOf(port)}`);
    });
  });

  // A song of its own for every test
  beforeEach(async () => {
    n += 1;
    song = await makeSong(client, scratch, `Song ${n}`);
    runs = join(scratch, `Song ${n}`, 'runs');
  });

  afterAll(async () => {
    over = true;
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
    expect(now.stages[2]!.paused).toEqual({ why: 'stopped', message: 'Stopped. Mix is not finished: 1 edit so far. Every change is in the activity list and can be undone. Resume to continue.' });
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

  test('an answer is not lost with a run that dies before the model has read it', async () => {
    const director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      script: (stage, run) => {
        if (stage !== 'prepare') return byTheBook(stage);
        if (run === 1) return [{ calls: [{ name: 'ask_user', input: { question: 'The tempo of the bass file is unsure. Is it 120?', options: ['Yes', 'No'] } }] }];
        // The plan's limit is reached before the model gives a single answer
        if (run === 2) return [{ error: 'usage_limit' }];
        return byTheBook(stage);
      },
    });
    director.start();
    await director.settled();
    director.say('Yes');
    await director.settled();
    let now = director.progress;
    expect(statuses(now)).toBe('prepare paused, arrange skipped, mix todo, master todo');
    expect(now.stages[0]).toMatchObject({ runs: 2, turns: 1, question: 'The tempo of the bass file is unsure. Is it 120?', told: ['Yes'] });

    // Also when the app was closed in between: the question and the answer are kept with where the work stands
    const again = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: (stage) => byTheBook(stage) });
    again.resume();
    await again.settled();
    now = again.progress;
    expect(statuses(now)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
    expect(promptOf('prepare')).toContain('You asked the user: "The tempo of the bass file is unsure. Is it 120?"\nThey answered: "Yes"');
    // Carried through: the next run is not told again
    expect(now.stages[0]).toMatchObject({ question: null, told: [] });
  });

  test('what the user said to a run that did not finish is told to the run that takes the stage up again', async () => {
    let director: Director;
    let sayOnce = true;
    director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      onChange: (progress) => {
        // Written while the first edit of Prepare is being made: it goes out with that edit's result
        if (sayOnce && progress.running === 'prepare' && progress.working) {
          sayOnce = false;
          director.say('Leave the voice as it is.');
        }
      },
      script: (stage, run) => (stage === 'prepare' && run === 1 ? [{ calls: [quieter(song.bass, -14, 'The bass is brought in line with the others.')] }, { error: 'usage_limit' }] : byTheBook(stage)),
    });
    director.start();
    await director.settled();
    expect(director.progress.stages[0]).toMatchObject({ status: 'paused', told: ['Leave the voice as it is.'] });
    const first = JSON.parse(readFileSync(join(runs, readdirSync(runs).filter((name) => name.includes(' prepare ')).sort()[0]!), 'utf8'));
    expect(first.calls[0].text).toMatch(/MESSAGE FROM THE USER, sent while you worked\. It outranks your own goals; act on it first:\n"Leave the voice as it is\."$/);

    director.say('And go easy on the bass.');
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
    expect(promptOf('prepare')).toContain(
      'The user said this to the run before this one, which did not finish. It outranks your own goals. Hold what was done so far against it, and do what is still missing:\n"Leave the voice as it is."\n\nThe user says, and this outranks your own goals:\n"And go easy on the bass."',
    );
    expect(director.progress.stages[0]!.told).toEqual([]);
  });

  test('words and Stop that come while no run is there to take them: no second run begins, and the next one does not start', async () => {
    // The checkpoint before the first stage takes its time: the work is under way, and there is no run yet
    const gate = (): { wait: Promise<void>; open(): void } => {
      let open!: () => void;
      const wait = new Promise<void>((resolve) => (open = resolve));
      return { wait, open };
    };
    let held = gate();
    const engine = hooked(client, async (name) => {
      if (name === 'history.checkpoint') await held.wait;
    });
    const director = new Director({ engine, backend: 'fake', runsFolder: runs, script: byTheBook });
    director.start();
    director.say('The bass is the lead here.');
    held.open();
    await director.settled();
    let now = director.progress;
    expect(statuses(now)).toBe('prepare waiting, arrange skipped, mix todo, master todo');
    expect(now.stages[0]!.runs).toBe(1);
    expect(readdirSync(runs).filter((name) => name.includes(' prepare '))).toHaveLength(1);
    expect(promptOf('prepare')).toContain('The user says, and this outranks your own goals:\n"The bass is the lead here."');
    expect((await project()).checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare']);

    // Just finish it, and Stop while the checkpoint after Mix is taken: Master does not begin
    director.configure({ mode: 'finish' });
    held = gate();
    let stopOnce = true;
    const stopper = setInterval(() => {
      if (stopOnce && director.progress.stages[2]!.summary !== null) {
        stopOnce = false;
        director.stop();
        held.open();
      }
    }, 5);
    // Prepare's approval needs no checkpoint; the first one that waits is the one after Mix
    director.approve();
    await director.settled();
    clearInterval(stopper);
    now = director.progress;
    expect(statuses(now)).toBe('prepare done, arrange skipped, mix done, master todo');
    expect(now.chat.at(-1)).toMatchObject({ from: 'app', kind: 'note', words: 'Stopped before Master began.', stage: 'master' });
    expect(director.busy).toBe(false);
    // …and Start goes on from there
    director.start();
    await director.settled();
    expect(statuses(director.progress)).toBe('prepare done, arrange skipped, mix done, master done');
  });

  test('an engine that stops answering does not hold the run for ever: Stop ends it, and so does the time limit', async () => {
    let hangs = false;
    let reached = 0;
    const engine = hooked(client, async (name) => {
      if (!hangs || name === 'history.checkpoint') return;
      reached += 1;
      await new Promise(() => {});
    });
    const director = new Director({ engine, backend: 'fake', runsFolder: runs, script: byTheBook, engineAnswersWithin: { seconds: 900, secondsAfterStop: 0.2 } });
    hangs = true;
    director.start();
    while (reached === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    director.stop();
    await director.settled();
    expect(director.busy).toBe(false);
    expect(director.progress.stages[0]!.status).not.toBe('done');

    // Without Stop: the command is given up when its time is over
    const second = new Director({ engine, backend: 'fake', runsFolder: runs, script: byTheBook, engineAnswersWithin: { seconds: 0.3, secondsAfterStop: 15 } });
    reached = 0;
    second.start();
    await second.settled();
    expect(reached).toBeGreaterThan(0);
    expect(second.busy).toBe(false);
    expect(second.progress.stages[0]!.status).not.toBe('done');
    hangs = false;
  }, 60000);

  test('a file of where the work stands that is not what the app writes does not stop the project from opening', async () => {
    mkdirSync(runs, { recursive: true });
    const file = join(runs, 'progress.json');
    const fresh = 'prepare todo, arrange skipped, mix todo, master todo';

    // Not this app's at all: set aside, said, and the work starts from the first stage
    for (const text of ['{"limits": null}', '{"stages": {}}', '{"mode": "finish", "stages": [', 'null']) {
      writeFileSync(file, text);
      const director = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
      const now = director.progress;
      expect(statuses(now)).toBe(fresh);
      expect(now).toMatchObject({ started: false, mode: 'staged', limits: { edits: 40, turns: 80, roundsPerGoal: 5 }, target: presets.streaming });
      expect(now.chat).toHaveLength(1);
      expect(now.chat[0]).toMatchObject({ from: 'app', kind: 'note', stage: null });
      expect(now.chat[0]!.words).toMatch(/^Could not read where the AI's work stood \(runs\/progress\.json\)\. The file was set aside as "progress unreadable [\dTZ-]+\.json"\. The stages start again from the first\. The project itself is not changed\.$/);
      expect(existsSync(file)).toBe(false);
      const aside = readdirSync(runs).filter((name) => name.startsWith('progress unreadable '));
      expect(aside.length).toBeGreaterThanOrEqual(1);
      expect(aside.some((name) => readFileSync(join(runs, name), 'utf8') === text)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    // This app's, with parts that do not fit: what fits is taken, the rest is as a fresh start has it
    writeFileSync(
      file,
      JSON.stringify({
        mode: 'finish',
        target: { name: 'Loud' },
        limits: { edits: 'many', turns: 20 },
        started: true,
        startCheckpointId: 7,
        chat: [{ from: 'app', kind: 'note', words: 'Kept.', stage: null, at: '2027-01-01T00:00:00.000Z' }, { from: 'nobody' }, 'words'],
        stages: [
          { stage: 'prepare', status: 'waiting', summary: 'The bass was turned down.', checks: 'none', needsEar: ['The bass.', 3], actions: [{ n: 1, reason: 'Half an edit.' }], turns: 'three', paused: { why: 'tired' } },
          { stage: 'mix', status: 'running' },
          { stage: 'encore', status: 'done' },
          null,
        ],
      }),
    );
    const director = new Director({ engine: client, backend: 'fake', runsFolder: runs, script: byTheBook });
    const now = director.progress;
    expect(statuses(now)).toBe('prepare waiting, arrange skipped, mix paused, master todo');
    expect(now).toMatchObject({ mode: 'finish', started: true, target: presets.streaming, limits: { edits: 40, turns: 20, roundsPerGoal: 5 }, startCheckpointId: null });
    expect(now.chat.map((line) => line.words)).toEqual(['Kept.']);
    expect(now.stages[0]).toMatchObject({ summary: 'The bass was turned down.', checks: [], needsEar: ['The bass.'], actions: [], turns: 0, paused: null, told: [] });
    expect(now.stages[2]!.paused).toMatchObject({ why: 'stopped' });
    expect(now.stages).toHaveLength(4);
    expect(existsSync(file)).toBe(true);

    // Every change is written whole: nothing half done is left beside the file
    director.configure({ mode: 'staged' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ mode: 'staged', started: true });
    expect(readdirSync(runs).filter((name) => name.endsWith('.part'))).toEqual([]);
  });
});
