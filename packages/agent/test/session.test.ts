// The agent's tools against the real engine: what a stage may do, that an edit is measured before and after and taken
// back when it made its own goal worse, and that the rules hold whatever a model sends. No model is needed: the tools
// are called as a model would call them.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, EngineError, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, Session, type Action, type Stage } from '../src/index.ts';
import { call, hooked, makeSong, user, type Song } from './song.ts';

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
    expect(names('prepare')).toEqual([...reading, 'edit_mix', 'edit_plugins', 'edit_clips', 'set_tempo', 'ask_user', 'finish_stage']);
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

    // A master fader that is turned down does not make the room: the peak is judged as with the fader at 0 dB
    const master = (await client.command('project.getState', { meta: user, detail: 'full' })).project!.tracks.find((one) => one.kind === 'master')!;
    await client.command('track.setVolume', { meta: user, trackId: master.id, volumeDb: -20 });
    const hidden = await call(session('mix'), 'finish_stage', { summary: 'The levels are set and the voice is less covered by the guitar.', needs_ear: ['Whether the voice sits where you want it.'] });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(/True peak of the mix -\d+\.\d\d dBTP with the master fader at -20\.00 dB, so \d\.\d\d dBTP with it at 0 dB; it should be at or below -3 dBTP\./);
    await client.command('track.setVolume', { meta: user, trackId: master.id, volumeDb: 0 });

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

  test('tries are counted for each stretch of the song by itself', async () => {
    const start = await mark();
    const mix = session('mix', { limits: { roundsPerGoal: 1 } });
    const quieter = (section: string, volumeDb: number) =>
      call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down', section_id: section }, commands: [volume(song.bass, volumeDb)] });
    expect((await quieter(song.verse, -13)).text).toContain('Try 1 of 1 at this goal.');
    // The chorus is another goal, though the number and the track are the same
    expect((await quieter(song.chorus, -14)).text).toContain('Try 1 of 1 at this goal.');
    expect((await quieter(song.verse, -15)).text).toMatch(/^1 edits have been made towards this goal/);
    await backTo(start);
  });

  test('an edit that changes nothing says so, is not counted, and never takes back a step of someone else', async () => {
    const start = await mark();
    const peakDown = { measure: 'true_peak_db', of: 'mix', direction: 'down' };
    const nothing = 'Nothing changed: the project already was as these commands leave it. No edit was made, and none is counted.';

    const plain = session('mix');
    expect(await call(plain, 'edit_mix', { reason: 'The guitar is set to where it stands already.', goal: peakDown, commands: [volume(song.guitar, -12)] })).toEqual({ text: nothing, isError: false });
    expect(plain.actions).toHaveLength(0);

    // The user raises the bass after the goal was measured and before the commands arrive: the mix peaks higher for
    // it, and the newest step of the project is theirs
    const actions: Action[] = [];
    const sent: string[] = [];
    const engine = hooked(client, async (name) => {
      sent.push(name);
      if (name === 'batch.apply') await client.command('track.setVolume', { meta: user, trackId: song.bass, volumeDb: -3 });
    });
    const mix = session('mix', { engine, onAction: (action) => actions.push(action) });
    const same = await call(mix, 'edit_mix', { reason: 'The guitar is set to where it stands already.', goal: peakDown, commands: [volume(song.guitar, -12)] });
    expect(same).toEqual({ text: nothing, isError: false });
    expect(actions).toHaveLength(0);
    expect(sent).not.toContain('history.undo');
    expect((await track(song.bass)).volumeDb).toBe(-3);
    expect((await client.command('history.list', { meta: user, limit: 1 })).entries[0]).toMatchObject({ command: 'track.setVolume', source: 'user', undone: false });
    // It was no try at the goal either
    expect((await call(mix, 'edit_mix', { reason: 'The guitar comes down so the mix peaks lower.', goal: peakDown, commands: [volume(song.guitar, -20)] })).text).toContain('Edit 1 of 40 in this stage. Try 1 of 5 at this goal.');
    await backTo(start);
  });

  test("an edit that got worse is taken back only while it is the newest step, and the model is told the truth when it can't be", async () => {
    const start = await mark();
    const louder = (mix: Session) => call(mix, 'edit_mix', { reason: 'The guitar goes up, which can only raise the peak.', goal: { measure: 'true_peak_db', of: 'mix', direction: 'down' }, commands: [volume(song.guitar, -6)] });

    // The undo says which revision it is meant for: an engine that checks can hold it to that
    const undos: Array<Record<string, unknown>> = [];
    const watched = session('mix', { engine: hooked(client, (name, params) => void (name === 'history.undo' && undos.push(params.meta as Record<string, unknown>))) });
    expect((await louder(watched)).text).toMatch(/^TAKEN BACK: the goal got worse\./);
    expect(undos).toEqual([{ source: 'agent', runId: watched.meta.runId, reason: 'Taken back: it made its own goal worse.', baseRevision: watched.actions[0]!.step }]);
    expect(watched.actions[0]).toMatchObject({ outcome: 'reverted', revision: watched.actions[0]!.step + 1 });

    // The user moves the voice while the edit is measured: their step is the newest, and it is not the one to undo
    let phase = 0;
    const meanwhile = session('mix', {
      engine: hooked(client, async (name) => {
        if (name === 'batch.apply') phase = 1;
        else if (name === 'analyze.mix' && phase === 1) {
          phase = 2;
          await client.command('track.setVolume', { meta: user, trackId: song.voice, volumeDb: -13 });
        }
      }),
    });
    const stands = await louder(meanwhile);
    expect(stands.text).toMatch(/^The goal got worse \(true peak in dBTP of the mix, down: -\d+\.\d\d before, -\d+\.\d\d after\), but the project was changed by someone else meanwhile, so this edit could not be taken back as one step\. It stands\./);
    expect(meanwhile.actions[0]).toMatchObject({ outcome: 'kept' });
    expect((await track(song.guitar)).volumeDb).toBe(-6);
    expect((await track(song.voice)).volumeDb).toBe(-13);
    await backTo(start);

    // An engine that refuses the undo: the edit stays, and that is what is said
    const refusing = session('mix', {
      engine: hooked(client, (name) => {
        if (name === 'history.undo') throw new EngineError(-32000, 'The newest step is not one of yours.', { code: 'CONFLICT' });
      }),
    });
    const refused = await louder(refusing);
    expect(refused.text).toMatch(/after\), but the engine refused to undo it \(CONFLICT: The newest step is not one of yours\.\), so this edit could not be taken back as one step\. It stands\./);
    expect(refusing.actions[0]).toMatchObject({ outcome: 'kept' });
    expect((await track(song.guitar)).volumeDb).toBe(-6);
    await backTo(start);
  });

  test('whatever fails after an edit reached the project, the edit is written down, counted and said to be there', async () => {
    const start = await mark();
    const down = () => new Error('The engine is starting again.');
    const edit = (mix: Session) => call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, -15)] });

    // Only the measurement after the edit fails: the edit is taken back, as one whose effect is not known
    let applied = false;
    const actions: Action[] = [];
    const unmeasured = session('mix', {
      onAction: (action) => actions.push(action),
      engine: hooked(client, (name) => {
        if (name === 'batch.apply') applied = true;
        else if (applied && name === 'analyze.track') throw down();
      }),
    });
    const back = await edit(unmeasured);
    expect(back.text).toMatch(/^TAKEN BACK: its effect could not be measured \(The engine is starting again\.\)\. The project is as it was before this edit\./);
    expect(back.text).toContain('Edit 1 of 40 in this stage. Try 1 of 5 at this goal.');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ n: 1, outcome: 'reverted', after: null });
    expect((await track(song.bass)).volumeDb).toBe(-12);

    // The engine is gone from the moment the edit is in: nothing can be measured or taken back
    applied = false;
    const gone = session('mix', {
      onAction: (action) => actions.push(action),
      engine: hooked(client, (name) => {
        if (name === 'batch.apply') applied = true;
        else if (applied) throw down();
      }),
    });
    const left = await edit(gone);
    applied = false;
    expect(left.text).toBe(
      'The edit was applied, but its effect could not be measured (The engine is starting again.), and it could not be taken back: the engine did not answer (The engine is starting again.). It stands, unmeasured. Look at the project again with get_project before you go on, and undo it with an edit of your own if it should go.\nEdit 1 of 40 in this stage. Try 1 of 5 at this goal.',
    );
    expect(left.text).not.toContain('Nothing was changed');
    expect(gone.actions).toHaveLength(1);
    expect(actions[1]).toMatchObject({ n: 1, outcome: 'kept', after: null, reason: 'The bass comes down a little.' });
    expect((await track(song.bass)).volumeDb).toBe(-15);
    await backTo(start);
  });

  test('an edit that silences what was to get louder is taken back', async () => {
    const mix = session('mix');
    const silenced = await call(mix, 'edit_mix', { reason: 'The bass is turned all the way down.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'up' }, commands: [volume(song.bass, -100)] });
    expect(silenced.text).toMatch(/^TAKEN BACK: the goal got worse\. integrated loudness in LUFS of "Bass", up: -\d+\.\d\d before, nothing to measure after\. The project is as it was before this edit\./);
    expect((await track(song.bass)).volumeDb).toBe(-12);
    expect(mix.actions[0]).toMatchObject({ outcome: 'reverted', after: null });
  });

  test('an edit that takes every clip away is kept where less sound was its goal: silence is a value, not a failure', async () => {
    const start = await mark();
    const arrange = session('arrange');
    const clips = (await project()).tracks.flatMap((one) => one.clips.map((clip) => clip.id));
    expect(clips.length).toBeGreaterThan(1);
    const commands = clips.map((clipId) => ({ command: 'clip.delete', params: { clipId } }));
    const cleared = await call(arrange, 'edit_clips', { reason: 'What was imported is cleared, so that the song can be built anew.', goal: { measure: 'integrated_lufs', of: 'mix', direction: 'down' }, commands });
    expect(cleared.isError).toBe(false);
    expect(cleared.text).toMatch(/^Kept\. integrated loudness in LUFS of the mix, down: -\d+\.\d\d before, and nothing sounds there now\./);
    expect((await project()).tracks.flatMap((one) => one.clips)).toEqual([]);
    expect(arrange.actions[0]).toMatchObject({ outcome: 'kept', after: null });
    await backTo(start);
  });

  test('small moves hold for what an edit makes and sets in one step, and for a compressor worked by automation', async () => {
    const start = await mark();
    const mix = session('mix');
    const beyond = /^This goes beyond a small move: /;

    // An EQ that is set in the step that inserts it, by the id the model gave it
    const eq = await call(mix, 'edit_plugins', {
      reason: 'The guitar gives way at 1 kHz, where the voice is.',
      goal: { measure: 'band_db', of: song.guitar, hz: 1000, direction: 'down' },
      commands: [
        { command: 'plugin.insert', params: { trackId: song.guitar, type: 'eq', id: 'plg_aaaaaaaaaaaa' } },
        { command: 'plugin.setParameters', params: { pluginId: 'plg_aaaaaaaaaaaa', parameters: { 'band4.on': true, 'band4.gainDb': -18 } } },
      ],
    });
    expect(eq.isError).toBe(true);
    expect(eq.text).toMatch(/^This goes beyond a small move: band4\.gainDb of the EQ on "Guitar" at -18 dB\./);

    expect((await track(song.guitar)).plugins).toHaveLength(0);

    // A compressor that stands open is a small move. Worked by automation it is judged where the lane takes it furthest.
    const open = await call(mix, 'edit_plugins', {
      reason: 'A compressor on the bass, open for now.',
      goal: { measure: 'crest_db', of: song.bass, direction: 'down' },
      commands: [{ command: 'plugin.insert', params: { trackId: song.bass, type: 'compressor', id: 'plg_bbbbbbbbbbbb', parameters: { thresholdDb: 0, ratio: 4 } } }],
    });
    expect(open.text).toMatch(/^Kept/);
    const automate = (parameterId: string, values: number[], more: Record<string, unknown> = {}) =>
      call(mix, 'edit_automation', {
        reason: 'The compressor closes in over the first bar.',
        goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' },
        commands: [{ command: 'automation.setPoints', params: { trackId: song.bass, target: { kind: 'parameter', pluginId: 'plg_bbbbbbbbbbbb', parameterId }, points: values.map((value, beat) => ({ beat, value })) } }],
        ...more,
      });
    const far = await automate('thresholdDb', [0, -50]);
    expect(far.isError).toBe(true);
    // The bass peaks at about -8 dB before its fader: a threshold of -50 at 4:1 takes off some 31 dB
    expect(far.text).toMatch(/^This goes beyond a small move: the compressor on "Bass", where its automation goes furthest, would take off about 31\.\d dB at the loudest moment \(peak -8\.0 dB, threshold -50 dB, ratio 4:1\)\./);
    expect((await track(song.bass)).automation).toHaveLength(0);
    // A threshold of -15 at 4:1 takes off some 5 dB
    expect((await automate('thresholdDb', [0, -15])).text).toMatch(/^Kept/);
    // With the threshold automated, a ratio is judged where the threshold's lane goes furthest: 20:1 there is some 7 dB
    const steep = await automate('ratio', [4, 20]);
    expect(steep.text).toMatch(beyond);
    expect(steep.text).toContain('threshold -15 dB, ratio 20:1');
    expect((await automate('ratio', [4, 20], { why_further: 'The bass jumps out on single notes and has to be held.' })).text).toMatch(/^(Kept|TAKEN BACK)/);

    // A compressor on a bus that the same edit makes has nothing to measure yet: it is held to what it would take
    // off sound at full scale. No tool of today takes both commands in one edit; the rule is there for when one does.
    const now = await project();
    const together = (parameters: Record<string, unknown>) =>
      (mix as unknown as { bigMoves(project: Project, edits: unknown[]): Promise<string[]> }).bigMoves(now, [
        { command: 'track.create', params: { kind: 'bus', name: 'Band', id: 'trk_aaaaaaaaaaaa' } },
        { command: 'plugin.insert', params: { trackId: 'trk_aaaaaaaaaaaa', type: 'busCompressor', parameters } },
      ]);
    expect(await together({ thresholdDb: -40, ratio: 10 })).toEqual([
      'the bus compressor on "Band", a track this edit makes and that can\'t be measured yet, would take off about 36.0 dB of sound that reaches full scale (threshold -40 dB, ratio 10:1)',
    ]);
    expect(await together({ thresholdDb: -10, ratio: 2 })).toEqual([]);
    await backTo(start);
  });

  test('what a model sends is held to the tool, whoever carries the call: shape, lengths, and nothing after the run has ended', async () => {
    const revision = (await project()).revision;
    const mix = session('mix');
    const edit = (more: Record<string, unknown>) =>
      call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, -15)], ...more });

    expect(await edit({ goal: { measure: 'integrated_lufs', of: song.bass, direction: 'lower' } })).toEqual({ text: 'The input does not fit edit_mix: the input.goal.direction should be one of up, down, to. Nothing was done.', isError: true });
    expect((await edit({ goal: { measure: 'loudness', of: song.bass, direction: 'down' } })).text).toMatch(/^The input does not fit edit_mix: the input\.goal\.measure should be one of integrated_lufs, /);
    expect((await edit({ reason: '        ' })).text).toBe('The input does not fit edit_mix: the input.reason should be at least 8 characters long. Nothing was done.');
    expect((await edit({ commands: [] })).text).toBe('The input does not fit edit_mix: the input.commands should have at least 1. Nothing was done.');
    expect((await edit({ commands: Array.from({ length: 41 }, () => volume(song.bass, -15)) })).text).toBe('The input does not fit edit_mix: the input.commands should have at most 40. Nothing was done.');
    expect((await call(mix, 'edit_mix', { reason: 'The bass comes down a little.', commands: [volume(song.bass, -15)] })).text).toMatch(/^The input does not fit edit_mix: the input is missing "goal"/);

    const finish = (more: Record<string, unknown>) => call(mix, 'finish_stage', { summary: 'The levels are set and the voice is less covered by the guitar.', needs_ear: ['Whether the voice sits where you want it.'], ...more });
    expect((await finish({ needs_ear: [] })).text).toBe('The input does not fit finish_stage: the input.needs_ear should have at least 1. Nothing was done.');
    expect((await finish({ needs_ear: ['  '] })).text).toBe('"needs_ear" has to name at least one thing a person should listen to before trusting this. Nothing was done.');
    expect((await call(mix, 'finish_stage', { needs_ear: ['Whether the voice sits where you want it.'] })).text).toMatch(/is missing "summary"/);
    expect(mix.ended).toBeNull();
    expect(mix.actions).toHaveLength(0);
    expect((await project()).revision).toBe(revision);

    // A loop that goes on with the calls of an answer after the one that finished the stage: they are not done
    expect((await finish({})).isError).toBe(false);
    expect(await edit({})).toEqual({ text: 'The run has ended with finish_stage. Nothing was done.', isError: true });
    expect((await project()).revision).toBe(revision);
  });

  test('the model edits again and again without looking, as long as nobody else changed the project', async () => {
    const start = await mark();
    const mix = session('mix');
    await call(mix, 'get_project');
    const down = (volumeDb: number) => call(mix, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, volumeDb)] });
    for (const volumeDb of [-13, -14, -15]) {
      const done = await down(volumeDb);
      expect(done.text).toMatch(/^Kept\./);
      expect(done.text).not.toContain('changed by someone else');
    }
    // Also after one of its own was taken back
    expect((await call(mix, 'edit_mix', { reason: 'The bass goes up, against its goal.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [volume(song.bass, -9)] })).text).toMatch(/^TAKEN BACK/);
    expect((await down(-16)).text).toMatch(/^Kept\./);
    await backTo(start);
  });

  test('an edit elsewhere does not carry the model past a change of the user that it has not seen', async () => {
    const start = await mark();
    const mix = session('mix');
    await call(mix, 'get_project');
    await client.command('track.setVolume', { meta: user, trackId: song.bass, volumeDb: -10 });
    const quieter = (trackId: string, volumeDb: number) => call(mix, 'edit_mix', { reason: 'It comes down a little.', goal: { measure: 'integrated_lufs', of: trackId, direction: 'down' }, commands: [volume(trackId, volumeDb)] });

    // The guitar is not what the user touched: the edit goes through, and says that the project has moved on
    const guitar = await quieter(song.guitar, -14);
    expect(guitar.text).toMatch(/^Kept\. .*\nThe project was changed by someone else since you last read it\. Read it again with get_project before you go on\.\nEdit 1 of 40/s);
    // One track or the parts are not the whole project: the user's change of the bass is still unseen
    await call(mix, 'get_track', { track_id: song.guitar });
    await call(mix, 'get_parts');
    const bass = await quieter(song.bass, -15);
    expect(bass.isError).toBe(true);
    expect(bass.text).toMatch(/^CONFLICT: /);
    expect((await track(song.bass)).volumeDb).toBe(-10);
    // Having been shown how the bass stands now, the model can act on it
    expect((await quieter(song.bass, -15)).text).toMatch(/^Kept\./);
    await backTo(start);
  });

  test('stop ends at once what only measures, and the engine is told to let the job go', async () => {
    const sent: string[] = [];
    // A render that never ends, as through a plugin that hangs
    const engine = hooked(client, async (name, params) => {
      sent.push(name);
      if (name === 'analyze.mix' || name === 'job.status') return { job: { ...(await client.command(name, params as never)).job, stage: 'running', progress: 0.5 } };
      return undefined;
    });
    const mix = session('mix', { engine });
    const measuring = call(mix, 'measure', { what: 'mix' });
    const late = call(mix, 'measure', { what: 'mix' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    mix.stop();
    expect(await measuring).toEqual({ text: 'The run was stopped while this was being measured.', isError: true });
    expect(await late).toEqual({ text: 'The run has been stopped. Nothing was done.', isError: true });
    expect(sent).toContain('job.cancel');
    await mix.idle();
  });
});
