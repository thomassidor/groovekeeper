// The ways of spending fewer tokens on a song, each with a switch of its own: short handles for ids, the first
// measurements and the fades at cuts done by the app, a long stage in short runs, and less thinking for Prepare and
// Master. What each changes in what the model is told, and that the project comes out as it would without it.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FakeScript } from 'keeperkit/llm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { allSaving, Director, effortFor, Handles, noSaving, runStage, savingFrom, Session, shortRunsOf, stageInstructions, systemPrompt, usualLimits, presets, newRunId, type Progress } from '../src/index.ts';
import { cutFadeSeconds } from '../src/session.ts';
import { call, makeSong, user, type Song } from './song.ts';

describe('fewer tokens: what the model is told', () => {
  test('an id is a short handle in what the model reads, and the id again in what a tool gets', () => {
    const handles = new Handles();
    const text = handles.short('trk_aaaaaaaaaaaa · audio · "Bass" into trk_bbbbbbbbbbbb, clip clp_cccccccccccc of ast_dddddddddddd; again trk_aaaaaaaaaaaa. Not an id: trk_short, run_eeeeeeeeeeee.');
    expect(text).toBe('T1 · audio · "Bass" into T2, clip C1 of F1; again T1. Not an id: trk_short, run_eeeeeeeeeeee.');
    // Wherever it stands in what the model sends: in a list, in a target, in a command's params
    expect(handles.long({ goal: { of: 'T1' }, commands: [{ command: 'track.routeTo', params: { trackId: 'T1', toTrackId: 'T2' } }], track_ids: ['T2', 'T1'], at: { bar: 3 } })).toEqual({
      goal: { of: 'trk_aaaaaaaaaaaa' },
      commands: [{ command: 'track.routeTo', params: { trackId: 'trk_aaaaaaaaaaaa', toTrackId: 'trk_bbbbbbbbbbbb' } }],
      track_ids: ['trk_bbbbbbbbbbbb', 'trk_aaaaaaaaaaaa'],
      at: { bar: 3 },
    });
    // A name or a sentence for the user is words, whatever it looks like
    expect(handles.long({ name: 'T1', reason: 'T2', problems: [{ what: 'C1', fixed: true }], of: 'mix' })).toEqual({ name: 'T1', reason: 'T2', problems: [{ what: 'C1', fixed: true }], of: 'mix' });
    // A handle the model took for something it makes gets an id of its own, the same one every time, and the
    // next id the app gives out does not take its number
    const made = handles.long({ id: 'C2', clipId: 'C2' }) as { id: string; clipId: string };
    expect(made.id).toMatch(/^clp_[0-9a-z]{12}$/);
    expect(made.clipId).toBe(made.id);
    expect(handles.short(`${made.id} and clp_ffffffffffff`)).toBe('C2 and C3');
  });

  test('the switches are named one by one, all or none', () => {
    expect(savingFrom(undefined)).toEqual(noSaving);
    expect(savingFrom('none')).toEqual(noSaving);
    expect(savingFrom('all')).toEqual(allSaving);
    expect(savingFrom('steps, short')).toEqual({ steps: true, routine: false, short: true, light: false });
    expect(() => savingFrom('steps,cheap')).toThrow('There is no way of saving called "cheap": steps, routine, short, light, "all" or "none".');
  });

  test('the system prompt names its stage; with short handles it says what they are and that the project is already there', () => {
    expect(systemPrompt('arrange')).toMatch(/^You are the AI inside Groovekeeper, and this is its Arrange stage\./);
    expect(systemPrompt('master')).toContain('this is its Master stage');
    expect(systemPrompt('mix')).toContain('- Look before you change: `get_project` first, then `measure` what the stage is about.');
    expect(systemPrompt('mix')).toContain('- Ids look like trk_…, clp_…, plg_…');
    const short = systemPrompt('mix', { ...noSaving, short: true });
    expect(short).toContain('- Look before you change. Your first message holds the project and the mix as they are now: start from them');
    expect(short).toContain('- Ids are short handles: T3 is a track, C12 a clip, P2 an effect');
    expect(short).not.toContain('`get_project` first');
    expect(short).not.toContain('{{');
  });

  test('Mix is three short runs, Arrange two where there is flair, and the others one', () => {
    expect(shortRunsOf('mix').map((one) => one.name)).toEqual(['Balance', 'Dynamics and space', 'Movement']);
    expect(shortRunsOf('arrange', 'plenty').map((one) => one.name)).toEqual(['The song', 'Moments']);
    expect(shortRunsOf('arrange', 'none')).toEqual([]);
    expect(shortRunsOf('arrange', 'plenty', true)).toEqual([]);
    expect(shortRunsOf('prepare')).toEqual([]);
    expect(shortRunsOf('master')).toEqual([]);

    const plain = stageInstructions('mix', usualLimits, presets.streaming);
    expect(plain).not.toContain('short runs');
    expect(plain).not.toContain('{{');
    const second = stageInstructions('mix', usualLimits, presets.streaming, 'new', 'none', false, {
      routine: true,
      step: { n: 2, of: 3, step: shortRunsOf('mix')[1]!, handover: [{ name: 'Balance', words: 'The guitar is 6 dB down for the voice. Leave the bass where it is.' }], editsLeft: 31 },
    });
    expect(second).toContain('The app measured every track before you began: the numbers are in your first message. Measure again only what you change');
    expect(second).toContain('This stage is done in 3 short runs, each starting fresh from the project as it stands. This is run 2 of 3: Dynamics and space.');
    expect(second).toContain('call `next_step` with a hand-over for the next run');
    expect(second).toContain('31 of the stage\'s edits are left for this run and the ones after it.');
    expect(second).toContain('Hand-over from the runs before:\nBalance: The guitar is 6 dB down for the voice. Leave the bass where it is.');
    const last = stageInstructions('mix', usualLimits, presets.streaming, 'new', 'none', false, { step: { n: 3, of: 3, step: shortRunsOf('mix')[2]!, handover: [], editsLeft: 4 } });
    expect(last).toContain('It is the last run: end it with `finish_stage`, which checks the whole stage.');
    expect(last).not.toContain('next_step');
  });

  test('Prepare and Master think at medium where that switch is on, and nothing else changes', () => {
    const light = { ...noSaving, light: true };
    expect(effortFor('prepare', 'high', light)).toBe('medium');
    expect(effortFor('master', 'max', light)).toBe('medium');
    expect(effortFor('master', undefined, light)).toBe('medium');
    expect(effortFor('prepare', 'low', light)).toBe('low');
    expect(effortFor('arrange', 'high', light)).toBe('high');
    expect(effortFor('mix', 'xhigh', light)).toBe('xhigh');
    expect(effortFor('prepare', 'high', noSaving)).toBe('high');
  });
});

describe.skipIf(!engineProgram)('fewer tokens: runs against the engine, with a scripted model', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const finish = { name: 'finish_stage', input: { summary: 'The guitar was turned down 6 dB, so it covers the voice less.', needs_ear: ['Whether the balance is what you want.'] } };
  const records = (runs: string, stage: string): Array<Record<string, any>> =>
    readdirSync(runs)
      .filter((name) => name.includes(` ${stage} `) && name.endsWith('.json'))
      .sort()
      .map((name) => JSON.parse(readFileSync(join(runs, name), 'utf8')));

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-saving-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('short handles and first measurements: the model never sees an id, works with handles, and the edit reaches the right track', async () => {
    const song: Song = await makeSong(client, scratch, 'Short');
    const runs = join(scratch, 'Short', 'runs');
    const seen: string[] = [];
    // The scripted model reads the guitar's handle from its first message, as a model would
    const script: FakeScript = ({ turn, results, messages }) => {
      for (const result of results) seen.push(result.text);
      if (turn > 0) return { calls: [finish] };
      const handle = /(T\d+) · audio · \\?"Guitar/.exec(JSON.stringify(messages[0]))![1]!;
      return { calls: [{ name: 'edit_mix', input: { reason: 'The guitar comes down so that the voice is heard.', goal: { measure: 'integrated_lufs', of: handle, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: handle, volumeDb: -18 } }] } }] };
    };
    const run = await runStage({ engine: client, stage: 'mix', backend: 'fake', script, runsFolder: runs, saving: { ...noSaving, short: true, routine: true } });
    expect(run.outcome).toBe('finished');
    expect((await project()).tracks.find((track) => track.id === song.guitar)!.volumeDb).toBe(-18);

    const [record] = records(runs, 'mix');
    expect(record).toMatchObject({ prompts: 'v4', saving: ['routine', 'short'], step: null });
    // Nothing the model was sent or answered with holds an id
    const ids = /\b(trk|clp|plg|sec|prt|var|ast|chk)_[0-9a-z]{12}\b/;
    expect(record!.sent.prompt).not.toMatch(ids);
    expect(seen.join('\n')).not.toMatch(ids);
    expect(record!.sent.prompt).toMatch(/T1 · audio · "Voice" · -12\.0 dB/);
    expect(record!.sent.system).toContain('Ids are short handles');
    // The app's first measurements: every track in a line, after its devices and fader
    expect(record!.sent.prompt).toMatch(/Every track alone, after its devices and fader, measured now:\nT1 "Voice": -\d+\.\d LUFS, loudest 3 s -\d+\.\d LUFS, true peak -\d+\.\d dBTP, crest \d+\.\d dB, noise floor [^;]+; fullest 1 kHz -\d+\.\d[^\n]*\nT2 "Guitar": [^\n]*\nT3 "Bass": [^\n]*fullest 63 Hz/);
    expect(record!.sent.prompt).toContain('The app measured every track before you began: the numbers are in your first message.');
    // The run's own record holds what the tool was given: the real id
    expect(record!.calls[0]).toMatchObject({ tool: 'edit_mix', input: { goal: { of: song.guitar }, commands: [{ params: { trackId: song.guitar } }] } });
    expect(record!.actions).toHaveLength(1);
  }, 120000);

  test('Mix in three short runs: each starts fresh with what the ones before handed over, and to the user it is one stage', async () => {
    const song: Song = await makeSong(client, scratch, 'Steps');
    const runs = join(scratch, 'Steps', 'runs');
    const quieter = { name: 'edit_mix', input: { reason: 'The guitar comes down so that the voice is heard.', goal: { measure: 'integrated_lufs', of: song.guitar, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: song.guitar, volumeDb: -18 } }] } };
    const changes: Progress[] = [];
    const director = new Director({
      engine: client,
      backend: 'fake',
      runsFolder: runs,
      skip: ['prepare', 'arrange', 'master'],
      saving: () => ({ ...noSaving, steps: true }),
      onChange: (progress) => changes.push(progress),
      script: (stage, run) => {
        if (run === 1) return [{ calls: [quieter] }, { calls: [{ name: 'next_step', input: { handover: 'The guitar is 6 dB down so that the voice is heard. Leave the bass where it is.' } }] }];
        if (run === 2) return [{ calls: [{ name: 'next_step', input: { handover: 'No bus and no reverb: three tracks, and the brief asks for none.' } }] }];
        return [{ calls: [finish] }];
      },
    });
    director.configure({ mode: 'finish' });
    director.start();
    await director.settled();

    const mix = director.progress.stages.find((one) => one.stage === 'mix')!;
    expect(mix).toMatchObject({ status: 'done', runs: 3, step: null, summary: finish.input.summary });
    expect(mix.handover).toEqual([
      { name: 'Balance', words: 'The guitar is 6 dB down so that the voice is heard. Leave the bass where it is.' },
      { name: 'Dynamics and space', words: 'No bus and no reverb: three tracks, and the brief asks for none.' },
    ]);
    expect(mix.actions).toHaveLength(1);
    // While it ran it was one stage that was running, never one that waited or was done in between
    expect([...new Set(changes.map((progress) => progress.stages.find((one) => one.stage === 'mix')!.status))]).toEqual(['todo', 'running', 'done']);
    expect(director.progress.chat.filter((line) => line.kind === 'note').map((line) => line.words)).toEqual(['Mix: balance done. Next: dynamics and space.', 'Mix: dynamics and space done. Next: movement.']);
    // One checkpoint for the stage, as without the short runs
    expect((await project()).checkpoints.map((checkpoint) => checkpoint.name)).toEqual(['Before the AI', 'After Mix']);

    const [first, second, third] = records(runs, 'mix');
    expect([first!.step, second!.step, third!.step]).toEqual([
      { n: 1, of: 3, name: 'Balance' },
      { n: 2, of: 3, name: 'Dynamics and space' },
      { n: 3, of: 3, name: 'Movement' },
    ]);
    expect([first!.outcome, second!.outcome, third!.outcome]).toEqual(['step', 'step', 'finished']);
    const names = (record: Record<string, any>): string[] => record.sent.tools.map((tool: { name: string }) => tool.name);
    expect(names(first!)).toContain('next_step');
    expect(names(first!)).not.toContain('finish_stage');
    expect(names(third!)).toContain('finish_stage');
    expect(names(third!)).not.toContain('next_step');
    expect(first!.sent.prompt).toContain('This is run 1 of 3: Balance.');
    expect(first!.sent.prompt).not.toContain('Hand-over from the runs before');
    // The second run: the project as the first left it, what was done with its reason, and the hand-over
    expect(second!.sent.prompt).toContain('This is run 2 of 3: Dynamics and space.');
    expect(second!.sent.prompt).toContain('39 of the stage\'s edits are left for this run and the ones after it.');
    expect(second!.sent.prompt).toContain('Hand-over from the runs before:\nBalance: The guitar is 6 dB down so that the voice is heard. Leave the bass where it is.');
    expect(second!.sent.prompt).toContain('1. Kept: The guitar comes down so that the voice is heard.');
    expect(second!.sent.prompt).toMatch(/"Guitar" · -18\.0 dB/);
    expect(third!.sent.prompt).toContain('Dynamics and space: No bus and no reverb: three tracks, and the brief asks for none.');
    expect(third!.sent.prompt).toContain('It is the last run: end it with `finish_stage`');
    // Words from the user after it is done: the stage runs once more, as one run
    director.say('The bass a little louder.');
    await director.settled();
    const again = records(runs, 'mix')[3]!;
    expect(again.step).toBeNull();
    expect(again.sent.prompt).not.toContain('short runs');
    expect(again.sent.prompt).toContain('The bass a little louder.');
  }, 180000);

  test('the fades at cuts are the app\'s: when Arrange is finished, a clip cut in the middle of its recording gets a short fade there, and no other', async () => {
    const song: Song = await makeSong(client, scratch, 'Fades');
    const before = await project();
    const guitar = before.tracks.find((track) => track.id === song.guitar)!;
    // The guitar's clip plays its second second only: cut at both ends. The others play their recordings whole
    await client.command('clip.trim', { meta: user, clipId: guitar.clips[0]!.id, start: { seconds: 1 }, end: { seconds: 2 } });
    const input = { summary: 'The verse and the chorus stand as they were, each with its recordings.', needs_ear: ['Whether the chorus lifts.'], unfinished: 'Nothing was chosen: the song was left as it came.' };

    // Without the switch nothing is faded
    const plain = new Session({ engine: client, stage: 'arrange', runId: newRunId() });
    expect((await call(plain, 'finish_stage', input)).text).not.toContain('short fade');
    expect((await project()).tracks.flatMap((track) => track.clips.map((clip) => [clip.fadeInSeconds, clip.fadeOutSeconds]))).toEqual([[0, 0], [0, 0], [0, 0]]);

    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), routine: true });
    const done = await call(session, 'finish_stage', input);
    expect(done.isError).toBe(false);
    expect(done.text).toContain('The app gave 1 clip a short fade where it is cut in the middle of a recording.');
    const after = await project();
    const fades = (id: string): number[] => after.tracks.find((track) => track.id === id)!.clips.map((clip) => [clip.fadeInSeconds, clip.fadeOutSeconds]).flat();
    expect(fades(song.guitar)).toEqual([cutFadeSeconds, cutFadeSeconds]);
    expect(fades(song.voice)).toEqual([0, 0]);
    expect(fades(song.bass)).toEqual([0, 0]);
    // One step, with its reason, that can be undone like any other
    const { entries } = await client.command('history.list', { meta: user, limit: 1 });
    expect(entries[0]).toMatchObject({ command: 'batch.apply', reason: "A short fade on 1 clip cut in the middle of a recording (the app's routine work)" });
    await client.command('history.undo', { meta: user });
    expect((await project()).tracks.find((track) => track.id === song.guitar)!.clips.map((clip) => [clip.fadeInSeconds, clip.fadeOutSeconds])).toEqual([[0, 0]]);
  }, 120000);
});
