// The agent's tools against the real engine: what a stage may do, that an edit is measured before and after and taken
// back when it made its own goal worse, and that the rules hold whatever a model sends. No model is needed: the tools
// are called as a model would call them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, Session, type Action, type Stage } from '../src/index.ts';
import { call, makeSong, user, type Song } from './song.ts';

describe.skipIf(!engineProgram)("the agent's tools", () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const track = async (id: string) => (await project()).tracks.find((one) => one.id === id)!;
  const session = (stage: Stage, more: Partial<ConstructorParameters<typeof Session>[0]> = {}): Session => new Session({ engine: client, stage, runId: newRunId(), ...more });
  /** The number of the latest line of the log. */
  const mark = async (): Promise<number> => (await client.command('history.list', { meta: user, limit: 1 })).entries[0]?.seq ?? 0;
  /** Takes back every step made since a mark that is still in effect. */
  const backTo = async (seq: number): Promise<void> => {
    for (;;) {
      const { entries } = await client.command('history.list', { meta: user, limit: 100 });
      const standing = entries.filter((entry) => entry.seq > seq && !entry.undone && !/^history\./.test(entry.command));
      if (!standing.length) return;
      await client.command('history.undo', { meta: user });
    }
  };
  /** The guitar covers the voice less: a goal an edit can serve or hurt. */
  const lessCovered = () => ({ measure: 'masking', of: song.voice, by: song.guitar, direction: 'down' });
  const volume = (trackId: string, volumeDb: number) => ({ command: 'track.setVolume', params: { trackId, volumeDb } });

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-tools-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    song = await makeSong(client, scratch, 'Tools');
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('each stage is offered its own tools, described from the protocol', () => {
    const names = (stage: Stage): string[] => session(stage).tools().map((tool) => tool.name);
    const reading = ['get_project', 'get_track', 'get_parts', 'get_effect', 'measure', 'compare', 'get_actions'];
    expect(names('prepare')).toEqual([...reading, 'edit_mix', 'edit_plugins', 'edit_clips', 'ask_user', 'finish_stage']);
    // Where the user's own plugins can be put on a track, one can be looked at
    const looking = reading.flatMap((name) => (name === 'get_effect' ? [name, 'look_at_plugin'] : [name]));
    expect(names('mix')).toEqual([...looking, 'edit_mix', 'edit_plugins', 'edit_automation', 'edit_clips', 'ask_user', 'finish_stage']);
    expect(names('master')).toEqual([...looking, 'edit_mix', 'edit_plugins', 'edit_automation', 'ask_user', 'finish_stage']);

    const tools = session('mix').tools();
    const mix = tools.find((tool) => tool.name === 'edit_mix')!;
    // The command's line is made from the protocol file: its parameters, with their ranges, and what it is for
    expect(mix.description).toMatch(/track\.setVolume \{trackId: TrackId, volumeDb: number -?\d+ to \d+\} - /);
    expect(mix.description).toContain('track.setSend {');
    expect(mix.description).not.toContain('meta');
    expect((mix.input_schema as { required: string[] }).required).toEqual(['reason', 'goal', 'commands']);
    // Transport, export, history and locks are in no tool of any stage
    for (const stage of ['prepare', 'mix', 'master'] as const) {
      const all = session(stage).tools().map((tool) => `${tool.description} ${JSON.stringify(tool.input_schema)}`).join(' ');
      for (const never of ['transport.', 'render.export', 'history.', 'track.setLocked', 'project.open', 'plugin.scan', 'audio.setDevice']) expect(all).not.toContain(never);
    }
    // Prepare may level a track and nothing else of the mix
    expect(session('prepare').tools().find((tool) => tool.name === 'edit_mix')!.description).not.toContain('track.setPan');
  });

  test('the project and a track are told in a screenful, with every id an edit needs', async () => {
    const mix = session('mix');
    const all = await call(mix, 'get_project');
    expect(all.isError).toBe(false);
    expect(all.text).toContain('"Tools": 120 bpm, 4/4');
    expect(all.text).toContain(`${song.voice} · audio · "Voice" · -12.0 dB · centre`);
    expect(all.text).toContain(`"Verse" bars 1 to 1 (${song.verse})`);
    expect(all.text.length).toBeLessThan(2000);

    const one = await call(mix, 'get_track', { track_id: song.guitar });
    expect(one.text).toMatch(/Clip: clp_[0-9a-z]{12} · "Tools guitar" · at bar 1 \(0:00\.0\) · 4\.0 s of the file from 0\.0 s/);
    expect((await call(mix, 'get_track', { track_id: 'trk_000000000000' })).text).toContain('There is no track trk_000000000000');
  });

  test('measuring: the mix, a track, a section, what covers what, a file', async () => {
    const mix = session('mix');
    const whole = await call(mix, 'measure', { what: 'mix' });
    expect(whole.text).toMatch(/^The whole mix, 0:04\.0 long\.\nLoudness: integrated -\d+\.\d LUFS/);
    expect(whole.text).toMatch(/Peaks: true peak -\d+\.\d dBTP/);
    expect(whole.text).toContain('"Verse" 0:00.0 to 0:02.0');
    expect(whole.text.length).toBeLessThan(2500);

    const voice = await call(mix, 'measure', { what: 'track', track_id: song.voice, detail: 'spectrum' });
    expect(voice.text).toContain('"Voice" alone, after its devices and fader');
    expect(voice.text).toContain('(bands left out are empty): 1 kHz -29.0\n'); // a tone at 0.1 of full scale on both sides, turned down 12 dB

    const chorus = await call(mix, 'measure', { what: 'track_source', track_id: song.voice, section_id: song.chorus });
    expect(chorus.text).toContain('0:02.0 long, from 0:02.0');

    const covered = await call(mix, 'measure', { what: 'masking', track_ids: [song.voice, song.guitar] });
    expect(covered.text).toMatch(new RegExp(`"Voice" \\(${song.voice}\\) by "Guitar" \\(${song.guitar}\\): (0\\.[5-9]\\d|1\\.00)\\. Most in: 1 kHz`));

    const asset = (await project()).assets[0]!;
    const file = await call(mix, 'measure', { what: 'file', asset_id: asset.id });
    expect(file.text).toContain(`The file "${asset.name}" as it was imported`);
    expect(file.text).toMatch(/Tempo: /);

    expect((await call(mix, 'measure', { what: 'track' })).text).toBe('"track" needs track_id.');
    expect((await call(mix, 'measure', { what: 'mix', section_id: 'sec_000000000000' })).text).toContain('The sections are: "Verse"');
  });

  test('an edit that serves its goal is kept, and says what it measured before and after', async () => {
    const start = await mark();
    const actions: Action[] = [];
    const working: Array<string | null> = [];
    const mix = session('mix', { onAction: (action) => actions.push(action), onWorking: (now) => working.push(now ? now.reason : null) });
    const done = await call(mix, 'edit_mix', { reason: 'The guitar comes down so that the voice is heard.', goal: lessCovered(), commands: [volume(song.guitar, -24)] });

    expect(done.isError).toBe(false);
    const numbers = /^Kept\. how much "Voice" is covered by "Guitar", down: (\d\.\d\d) before, (\d\.\d\d) after\.\nEdit 1 of 40 in this stage\. Try 1 of 5 at this goal\.$/.exec(done.text);
    expect(numbers).not.toBeNull();
    expect(Number(numbers![2])).toBeLessThan(Number(numbers![1]));
    expect((await track(song.guitar)).volumeDb).toBe(-24);

    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ n: 1, tool: 'edit_mix', outcome: 'kept', reason: 'The guitar comes down so that the voice is heard.', whyFurther: null });
    expect(actions[0]!.before).toBeGreaterThan(actions[0]!.after!);
    expect(working).toEqual(['The guitar comes down so that the voice is heard.', null]);

    // In the engine's own log: who, in which run, and why
    const { entries } = await client.command('history.list', { meta: user, limit: 1 });
    expect(entries[0]).toMatchObject({ command: 'batch.apply', source: 'agent', runId: mix.meta.runId, reason: 'The guitar comes down so that the voice is heard.', undone: false });
    expect((await call(mix, 'get_actions')).text).toMatch(/^1\. Kept: The guitar comes down so that the voice is heard\. Goal: how much "Voice" is covered by "Guitar", down: \d\.\d\d before, \d\.\d\d after\.$/);
    await backTo(start);
  });

  test('an edit that makes its own goal worse is taken back', async () => {
    const mix = session('mix');
    const before = await project();
    const done = await call(mix, 'edit_mix', { reason: 'The guitar goes up, which can only raise the peak.', goal: { measure: 'true_peak_db', of: 'mix', direction: 'down' }, commands: [volume(song.guitar, -6)] });

    expect(done.isError).toBe(false);
    expect(done.text).toMatch(/^TAKEN BACK: the goal got worse\. true peak in dBTP of the mix, down: -\d+\.\d\d before, -\d+\.\d\d after\. The project is as it was before this edit\./);
    const after = await project();
    expect(after.tracks).toEqual(before.tracks);
    expect(mix.actions[0]).toMatchObject({ outcome: 'reverted' });
    const { entries } = await client.command('history.list', { meta: user, limit: 2 });
    expect(entries.map((entry) => [entry.command, entry.source, entry.reason])).toEqual([
      ['history.undo', 'agent', 'Taken back: it made its own goal worse.'],
      ['batch.apply', 'agent', 'The guitar goes up, which can only raise the peak.'],
    ]);
    // It counts as an edit and as a try all the same
    expect(done.text).toContain('Edit 1 of 40 in this stage. Try 1 of 5 at this goal.');
  });

  test('what the engine refuses comes back as an error the model can act on, and nothing is changed', async () => {
    const mix = session('mix');
    const revision = (await project()).revision;
    const edit = (commands: unknown[], goal: Record<string, unknown> = lessCovered()) => call(mix, 'edit_mix', { reason: 'Trying what should not work.', goal, commands });

    const noSuch = await edit([volume('trk_000000000000', -6)]);
    expect(noSuch).toMatchObject({ isError: true });
    expect(noSuch.text).toMatch(/^NOT_FOUND: .*Nothing was changed\.$/);

    const tooFar = await edit([volume(song.guitar, 40)]);
    expect(tooFar.isError).toBe(true);
    expect(tooFar.text).toMatch(/^INVALID: /);

    // All or none: the first command was fine, the second not
    const half = await edit([volume(song.guitar, -20), volume(song.bass, 99)]);
    expect(half.text).toMatch(/^INVALID: /);

    await client.command('track.setLocked', { meta: user, trackId: song.bass, locked: true });
    const locked = await edit([volume(song.bass, -20)]);
    expect(locked.text).toMatch(/^LOCKED: /);
    expect((await call(mix, 'get_project')).text).toContain('LEFT AS IS: you can read it and not change it');
    // It can still be measured
    expect((await call(mix, 'measure', { what: 'track', track_id: song.bass })).isError).toBe(false);
    await client.command('track.setLocked', { meta: user, trackId: song.bass, locked: false });

    expect((await edit([volume(song.guitar, -20)], { measure: 'masking', of: song.voice, direction: 'down' })).text).toContain('A masking goal needs two tracks');
    expect((await edit([volume(song.guitar, -20)], { measure: 'band_db', of: 'mix', direction: 'down' })).text).toContain('needs hz');
    expect((await edit([volume(song.guitar, -20)], { measure: 'true_peak_db', of: 'trk_000000000000', direction: 'down' })).text).toContain('There is no track');

    expect((await project()).revision).toBe(revision + 2); // the lock and its taking away, nothing else
    expect(mix.actions).toHaveLength(0);
  });

  test('a stage does only what is its own', async () => {
    const reason = 'Trying what belongs to another stage.';
    const peakDown = { measure: 'true_peak_db', of: 'mix', direction: 'down' };

    // Prepare levels, and does not pan
    const prepare = session('prepare');
    const pan = await call(prepare, 'edit_mix', { reason, goal: peakDown, commands: [{ command: 'track.setPan', params: { trackId: song.guitar, pan: -0.5 } }] });
    expect(pan.text).toBe('"track.setPan" is not a command of edit_mix in the Prepare stage. It takes: track.setVolume.');
    // …and cleans up with an EQ or a gate, not with a compressor
    const squash = await call(prepare, 'edit_plugins', { reason, goal: peakDown, commands: [{ command: 'plugin.insert', params: { trackId: song.bass, type: 'compressor' } }] });
    expect(squash.text).toBe('The Prepare stage has these effects: eq, gate. "compressor" belongs to a later stage.');
    expect((await call(prepare, 'get_effect')).text).toMatch(/^eq - EQ\..*\ngate - Gate\./);
    expect((await call(prepare, 'get_effect', { type: 'limiter' })).isError).toBe(true);

    // Master works on the master track only
    const master = session('master');
    const elsewhere = await call(master, 'edit_mix', { reason, goal: peakDown, commands: [volume(song.guitar, -20)] });
    expect(elsewhere.text).toContain('The Master stage works on the master track only');
    expect((await call(master, 'get_effect', { type: 'limiter' })).text).toContain('ceilingDb: -12 to 0 dB (default -1)');

    // A track with the user's recordings is not the agent's to delete
    const mix = session('mix');
    const gone = await call(mix, 'edit_mix', { reason, goal: peakDown, commands: [{ command: 'track.delete', params: { trackId: song.bass } }] });
    expect(gone.text).toContain('is not yours to delete');
    // No command of the history, the transport or the export gets through an edit tool
    const undo = await call(mix, 'edit_mix', { reason, goal: peakDown, commands: [{ command: 'history.undo', params: {} }] });
    expect(undo.text).toContain('"history.undo" is not a command of edit_mix');
    expect((await project()).tracks.find((one) => one.id === song.bass)).toBeDefined();
  });

  test('small moves, unless a reason is given: EQ within 6 dB, compression within 6 dB', async () => {
    const start = await mark();
    const mix = session('mix');
    const lessAt1k = { measure: 'band_db', of: song.guitar, hz: 1000, direction: 'down' };
    const cut = (gainDb: number, more: Record<string, unknown> = {}) =>
      call(mix, 'edit_plugins', {
        reason: 'The guitar gives way at 1 kHz, where the voice is.',
        goal: lessAt1k,
        commands: [{ command: 'plugin.insert', params: { trackId: song.guitar, type: 'eq', parameters: { 'band3.on': true, 'band3.frequencyHz': 1000, 'band3.gainDb': gainDb, 'band3.q': 2 } } }],
        ...more,
      });

    const far = await cut(-9);
    expect(far.isError).toBe(true);
    expect(far.text).toBe('This goes beyond a small move: band3.gainDb of the EQ on "Guitar" at -9 dB. Stay within 6 dB of EQ, 6 dB of compression and 8% of stretch, or send it again with "why_further" saying why this case needs more.');
    expect((await track(song.guitar)).plugins).toHaveLength(0);

    const small = await cut(-5);
    expect(small.text).toMatch(/^Kept\. the band around 1000 Hz of "Guitar", down: -\d+\.\d\d before, -\d+\.\d\d after\.\nNew: plugin plg_[0-9a-z]{12}\.\n/);
    const eq = (await track(song.guitar)).plugins[0]!;
    expect(eq.parameters['band3.gainDb']).toBe(-5);

    const further = await call(mix, 'edit_plugins', {
      reason: 'More of the same, where 5 dB was not enough.',
      goal: lessAt1k,
      commands: [{ command: 'plugin.setParameters', params: { pluginId: eq.id, parameters: { 'band3.gainDb': -10 } } }],
      why_further: 'The guitar is three times as strong as the voice in this band.',
    });
    expect(further.text).toMatch(/^Kept\./);
    expect(mix.actions.at(-1)).toMatchObject({ whyFurther: 'The guitar is three times as strong as the voice in this band.' });
    expect((await call(mix, 'get_effect', { plugin_id: eq.id })).text).toContain('"band3.gainDb":-10');
    expect((await call(mix, 'get_track', { track_id: song.guitar })).text).toContain('band3.on=true, band3.frequencyHz=1000, band3.gainDb=-10, band3.q=2');

    // A compressor: how much it would take off at the loudest moment is worked out from what the track measures.
    // The bass peaks at about -8 dB before its fader: a threshold of -30 at 4:1 takes off some 16 dB.
    const squash = (thresholdDb: number) =>
      call(mix, 'edit_plugins', {
        reason: 'The bass is held more evenly.',
        goal: { measure: 'crest_db', of: song.bass, direction: 'down' },
        commands: [{ command: 'plugin.insert', params: { trackId: song.bass, type: 'compressor', parameters: { thresholdDb, ratio: 4 } } }],
      });
    const hard = await squash(-30);
    expect(hard.text).toMatch(/^This goes beyond a small move: the compressor on "Bass" would take off about 16\.\d dB at the loudest moment \(peak -8\.0 dB, threshold -30 dB, ratio 4:1\)\./);
    expect((await squash(-14)).text).toMatch(/^(Kept|TAKEN BACK)/);

    await backTo(start);
    expect((await track(song.guitar)).plugins).toHaveLength(0);
  });

  test('the limits are counted in the tools: edits in a stage, and tries at one goal', async () => {
    const quieter = { measure: 'integrated_lufs', of: song.bass, direction: 'down' };
    const start = await mark();
    const down = (mix: Session, volumeDb: number, goal: Record<string, unknown> = quieter) => call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal, commands: [volume(song.bass, volumeDb)] });

    const twoTries = session('mix', { limits: { roundsPerGoal: 2 } });
    expect((await down(twoTries, -13)).text).toContain('Try 1 of 2 at this goal.');
    expect((await down(twoTries, -14)).text).toContain('Try 2 of 2 at this goal.');
    const third = await down(twoTries, -15);
    expect(third.isError).toBe(true);
    expect(third.text).toBe('2 edits have been made towards this goal (integrated loudness in LUFS of "Bass", down), which is the limit. Leave it where it is and go on to another goal, or finish the stage and say what was reached.');
    // Another goal is still open
    expect((await down(twoTries, -15, { measure: 'true_peak_db', of: song.bass, direction: 'down' })).text).toContain('Edit 3 of 40');

    // What earlier runs of the stage did counts too
    const threeEdits = session('mix', { limits: { edits: 4 }, earlier: twoTries.actions });
    expect((await down(threeEdits, -16)).text).toContain('Edit 4 of 4 in this stage.');
    const over = await down(threeEdits, -17, { measure: 'crest_db', of: song.bass, direction: 'down' });
    expect(over.text).toBe('This stage\'s limit of 4 edits is reached. Call finish_stage now, and say in "unfinished" what is left undone.');
    expect((await track(song.bass)).volumeDb).toBe(-16);

    await backTo(start);
    expect((await track(song.bass)).volumeDb).toBe(-12);
  });

  test('calls that arrive at once are done one at a time, in the order they came', async () => {
    const start = await mark();
    const mix = session('mix');
    const quieter = (of: string) => ({ measure: 'integrated_lufs', of, direction: 'down' });
    const [first, second, third] = await Promise.all([
      call(mix, 'edit_mix', { reason: 'First: the bass down.', goal: quieter(song.bass), commands: [volume(song.bass, -14)] }),
      call(mix, 'edit_mix', { reason: 'Second: the guitar down.', goal: quieter(song.guitar), commands: [volume(song.guitar, -14)] }),
      call(mix, 'get_actions'),
    ]);
    expect(first!.text).toContain('Edit 1 of 40');
    expect(second!.text).toContain('Edit 2 of 40');
    expect(third!.text.split('\n')).toHaveLength(2);
    expect(mix.calls.map((one) => one.tool)).toEqual(['edit_mix', 'edit_mix', 'get_actions']);
    const { entries } = await client.command('history.list', { meta: user, limit: 2 });
    expect(entries.map((entry) => entry.reason)).toEqual(['Second: the guitar down.', 'First: the bass down.']);
    await backTo(start);
  });

  test('what the user says while the model works goes out with the next tool result, once', async () => {
    const mix = session('mix');
    mix.say('Leave the bass alone, it is fine.');
    mix.say('  ');
    expect(mix.unheard).toEqual(['Leave the bass alone, it is fine.']);
    const next = await call(mix, 'get_actions');
    expect(next.text).toBe('No edit has been made in this stage yet.\n\nMESSAGE FROM THE USER, sent while you worked. It outranks your own goals; act on it first:\n"Leave the bass alone, it is fine."');
    expect(mix.unheard).toEqual([]);
    expect((await call(mix, 'get_actions')).text).toBe('No edit has been made in this stage yet.');
  });

  test('a change by the user that the model has not seen is a conflict, and after a look the edit goes through', async () => {
    const start = await mark();
    const mix = session('mix');
    await call(mix, 'get_project');
    await client.command('track.setVolume', { meta: user, trackId: song.bass, volumeDb: -10 });
    const edit = () => call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, -15)] });
    const stale = await edit();
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/^CONFLICT: /);
    expect((await track(song.bass)).volumeDb).toBe(-10);
    await call(mix, 'get_track', { track_id: song.bass });
    expect((await edit()).text).toMatch(/^Kept\./);
    await backTo(start);
  });

  test('once stopped, every tool refuses; an edit that was under way is seen through first', async () => {
    const start = await mark();
    const mix = session('mix');
    const under = call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, -15)] });
    const late = call(mix, 'edit_mix', { reason: 'This one comes too late.', goal: { measure: 'integrated_lufs', of: song.guitar, direction: 'down' }, commands: [volume(song.guitar, -15)] });
    mix.stop();
    await mix.idle();
    // The first had begun: it ends whole, kept or taken back, never half
    expect((await under).text).toMatch(/^(Kept\.|The run has been stopped)/);
    expect(await late).toEqual({ text: 'The run has been stopped. Nothing was done.', isError: true });
    expect((await track(song.guitar)).volumeDb).toBe(-12);
    await backTo(start);
  });

  test('finishing: the stage is measured, and is not finished while what it has to reach is off', async () => {
    // With every fader at 0 the three tones add up to more than full scale
    for (const id of [song.voice, song.guitar, song.bass]) await client.command('track.setVolume', { meta: user, trackId: id, volumeDb: 0 });
    const mix = session('mix');
    const finish = (more: Record<string, unknown> = {}) => call(mix, 'finish_stage', { summary: 'The levels are set and the voice is less covered by the guitar.', needs_ear: ['Whether the voice sits where you want it.'], ...more });

    const off = await finish();
    expect(off.isError).toBe(true);
    expect(off.text).toMatch(/^Not finished: .*True peak of the mix \d\.\d\d dBTP; it should be at or below -3 dBTP\. Put it right, or call finish_stage again with "unfinished"/);
    expect(mix.ended).toBeNull();

    const judged = await finish({ summary: 'The mix sounds really great now, with the voice up front.' });
    expect(judged.text).toBe('The summary says "sounds really great". You have not heard it. Say what was measured and which way it moved, and leave how it sounds to the user.');

    const anyway = await finish({ unfinished: 'The tracks are too hot and I ran out of edits.' });
    expect(anyway.isError).toBe(false);
    expect(mix.ended).toMatchObject({ how: 'finished', unfinished: 'The tracks are too hot and I ran out of edits.', needsEar: ['Whether the voice sits where you want it.'] });

    for (const id of [song.voice, song.guitar, song.bass]) await client.command('track.setVolume', { meta: user, trackId: id, volumeDb: -12 });
    const fine = session('mix');
    const done = await call(fine, 'finish_stage', { summary: 'The levels are set and the voice is less covered by the guitar.', needs_ear: ['Whether the voice sits where you want it.'], problems: [{ what: 'The bass hums at 50 Hz.', fixed: false, todo: 'Record it again.' }] });
    expect(done.text).toMatch(/^The Mix stage is finished\. Nothing clips in the mix\. True peak of the mix -\d+\.\d\d dBTP; it should be at or below -3 dBTP\./);
    expect(fine.ended).toMatchObject({ how: 'finished', unfinished: null, problems: [{ what: 'The bass hums at 50 Hz.', fixed: false, todo: 'Record it again.' }] });
    expect((fine.ended as { checks: Array<{ ok: boolean; must: boolean }> }).checks.filter((check) => check.must).every((check) => check.ok)).toBe(true);
  });

  test('a question ends the turn', async () => {
    const mix = session('mix');
    const asked = await call(mix, 'ask_user', { question: 'Which track is the lead?', options: ['Voice', 'Guitar'] });
    expect(asked).toEqual({ text: 'The question has been put to the user. Your turn ends here.', isError: false });
    expect(mix.ended).toEqual({ how: 'question', question: 'Which track is the lead?', options: ['Voice', 'Guitar'] });
  });
});
