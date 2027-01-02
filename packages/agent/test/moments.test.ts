// The moves at the changes of section, against the real engine: each is put in by the tool the model has, changes
// the song as it says, and comes out again leaving the song's own tracks as they were.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { FakeScript } from 'keeperkit/llm';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { listFiles, propose, runFileImport } from '../../file-import/src/index.ts';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { Director, newRunId, presets, Session, type Stage } from '../src/index.ts';
import { byTheBook } from '../src/scripted.ts';
import { measureTrack } from '../src/measure.ts';
import { addedSoundOf, buildMove, changeWords, filterFit, mixChange, stretchOf, changesOf, flairBus, flairTracks, heardUnderDb, isFlair, liftToBeHeard, momentsText, mostLiftDb, mostMoments, MoveError, stepsOf, type Moment } from '../src/moments.ts';
import { call, user, writeSound } from './song.ts';

describe.skipIf(!engineProgram)('moments: the moves at the changes of section', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let n = 0;
  let ids: Record<string, string> = {};
  let sections: string[] = [];

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  /** The song's own tracks, with what the tests look at of each clip. */
  const own = (now: Project): unknown => now.tracks.filter((track) => track.kind === 'audio' && !isFlair(track)).map((track) => [track.name, track.clips.map((clip) => [clip.id, clip.startBeats, +clip.offsetSeconds.toFixed(3), +clip.lengthSeconds.toFixed(3), clip.gainDb, +clip.fadeInSeconds.toFixed(3), +clip.fadeOutSeconds.toFixed(3)])]);
  const flair = (now: Project, name: string): Array<[number, number, number]> => (now.tracks.find((track) => track.name === name)?.clips ?? []).map((clip) => [clip.startBeats, +clip.offsetSeconds.toFixed(3), +clip.lengthSeconds.toFixed(3)] as [number, number, number]).sort((a, b) => a[0] - b[0]);

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-moments-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    // Three roles, two recordings of each: tones of four seconds, which are two bars at 120
    for (const [role, hz] of [['Drums', 100], ['Bass', 63], ['Vocals', 1000]] as const) {
      mkdirSync(join(scratch, 'recordings', role), { recursive: true });
      for (let take = 1; take <= 2; take++) writeSound(join(scratch, 'recordings', role, `take ${take}.wav`), 4, (t) => 0.1 * Math.sin(2 * Math.PI * hz * take * t));
    }
  });

  // A song of three sections of two bars, in which every track plays its first recording throughout
  beforeEach(async () => {
    n += 1;
    const files = listFiles(join(scratch, 'recordings'));
    await runFileImport(client, propose(files), { root: join(scratch, 'recordings'), projectFolder: join(scratch, `Song ${n}`), name: `Song ${n}`, bpm: 120 });
    const before = await project();
    ids = Object.fromEntries(before.tracks.map((track) => [track.name, track.id]));
    const adds = before.tracks.filter((track) => track.clips.length).flatMap((track) => [3, 5].map((bar) => ({ command: 'clip.add' as const, params: { trackId: track.id, assetId: track.clips[0]!.assetId, at: { bar }, lengthSeconds: 4 } })));
    await client.command('batch.apply', { meta: user, commands: adds as never });
    sections = [];
    for (const [name, startBar] of [['Verse', 1], ['Chorus', 3], ['Outro', 5]] as const) sections.push((await client.command('section.create', { meta: user, name, startBar, lengthBars: 2 })).section.id);
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('without flair Arrange has no such tools; with it, three', () => {
    const names = (flairPick?: 'none' | 'little' | 'plenty'): string[] => new Session({ engine: client, stage: 'arrange', runId: newRunId(), ...(flairPick ? { flair: flairPick } : {}) }).tools().map((tool) => tool.name).filter((name) => name.endsWith('moment') || name.endsWith('moments'));
    expect(names()).toEqual([]);
    expect(names('none')).toEqual([]);
    expect(names('little')).toEqual(['get_moments', 'add_moment', 'remove_moment']);
    expect(new Session({ engine: client, stage: 'mix', runId: newRunId(), flair: 'plenty' }).tools().map((tool) => tool.name)).not.toContain('add_moment');
    expect([mostMoments('none', 7), mostMoments('little', 7), mostMoments('little', 2), mostMoments('plenty', 7)]).toEqual([0, 3, 2, 7]);
  });

  test('a drop-out: everything stops for a beat, the step into the section grows, and taking it out leaves the song as it was', async () => {
    const before = await project();
    const told: Moment[][] = [];
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'little', onMoments: (all) => told.push(all) });
    const shown = await call(session, 'get_moments');
    expect(shown.text).toContain(`bar 3 · "Verse" into "Chorus" (${sections[1]}) · step 0.0 LU · no moment`);
    expect(shown.text).toContain('0 of at most 2 moments are in the song: 2 more may be added. One change takes one moment.');

    const added = await call(session, 'add_moment', { section_id: sections[1], move: 'drop_out', why: 'The chorus lands harder after a breath.' });
    expect(added.isError).toBe(false);
    expect(added.text).toMatch(/^mom_[0-9a-z]{12} is in\. Drop-out: everything stops for the last beat before "Chorus"\. In the mix it changes the level by (all there is|-[\d.]+ dB)(, and most at [\d.]+ k?Hz, by -[\d.]+ dB)?\. The step into "Chorus": 0\.0 LU before, \+\d+\.\d LU with it\. The user will keep it or drop it\.$/);
    const now = await project();
    // Every track's first clip ends a beat early, at beat 7, with a fade that does not click
    for (const track of now.tracks.filter((one) => one.kind === 'audio')) {
      expect(track.clips.map((clip) => [clip.startBeats, +clip.lengthSeconds.toFixed(3)])).toEqual([[0, 3.5], [8, 4], [16, 4]]);
      expect(track.clips[0]!.fadeOutSeconds).toBeCloseTo(0.005, 4);
    }
    // One step in the project's history, with the move's words as its reason
    expect(now.revision).toBe(before.revision + 1);
    const moment = told.at(-1)![0]!;
    expect(moment).toMatchObject({ sectionId: sections[1], sectionName: 'Chorus', bar: 3, move: 'drop_out', state: 'proposed', stepBefore: 0, why: 'The chorus lands harder after a breath.' });
    expect(moment.stepAfter!).toBeGreaterThan(0.5);
    expect(session.moments).toHaveLength(1);

    // One change takes one moment
    const again = await call(session, 'add_moment', { section_id: sections[1], move: 'lift', track_ids: [ids.Vocals], why: 'And the voice up a little.' });
    expect(again).toMatchObject({ isError: true });
    expect(again.text).toContain(`The change into "Chorus" has a moment already (${moment.id}: Drop-out`);
    expect((await call(session, 'get_moments')).text).toContain(`${moment.id}: Drop-out: everything stops for the last beat before "Chorus".`);

    const out = await call(session, 'remove_moment', { moment_id: moment.id });
    expect(out.text).toBe(`${moment.id} is out of the song.`);
    expect(own(await project())).toEqual(own(before));
    expect(told.at(-1)).toEqual([]);
  }, 120000);

  test('a drop-out of a bar lets a track play through, and leaves alone what the user leaves as it is', async () => {
    await client.command('track.setLocked', { meta: user, trackId: ids.Bass!, locked: true });
    const before = await project();
    const built = buildMove(before, { move: 'drop_out', section_id: sections[2]!, length: 'bar', keep_track_ids: [ids.Vocals!] });
    expect(built.words).toBe('Drop-out: everything stops for the last bar before "Outro", but "Vocals" and "Bass" play on.');
    // Only the drums are cut
    expect(built.apply.map((step) => step.command)).toEqual(['clip.trim', 'clip.setFades']);
    await client.command('batch.apply', { meta: { source: 'agent', runId: newRunId() }, commands: built.apply });
    expect((await project()).tracks.find((track) => track.name === 'Drums')!.clips.map((clip) => +clip.lengthSeconds.toFixed(3))).toEqual([4, 2, 4]);
    await client.command('batch.apply', { meta: user, commands: built.undo });
    expect(own(await project())).toEqual(own(before));
  }, 120000);

  test('a throw and a tail put what rings on the Flair tracks, which play into one bus', async () => {
    const before = await project();
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const thrown = await call(session, 'add_moment', { section_id: sections[1], move: 'throw', track_id: ids.Vocals, why: 'The last word echoes into the chorus.' });
    expect(thrown.text).toContain('Echo throw: the last beat of "Vocals" before "Chorus" rings on into it.');
    const tail = await call(session, 'add_moment', { section_id: sections[2], move: 'tail', track_ids: [ids.Drums, ids.Bass], why: 'The outro is quieter: the chorus rings out.' });
    expect(tail.text).toContain('Tail: the last bar of "Drums" and "Bass" rings out in reverb over the start of "Outro".');

    const now = await project();
    const bus = now.tracks.find((track) => track.name === flairBus)!;
    expect(bus.kind).toBe('bus');
    const echo = now.tracks.find((track) => track.name === flairTracks.echo)!;
    const space = now.tracks.find((track) => track.name === flairTracks.space)!;
    expect([echo.outputTrackId, space.outputTrackId]).toEqual([bus.id, bus.id]);
    // Only the effect is heard there: the sound itself plays on its own track
    expect(echo.plugins.map((plugin) => [plugin.type, plugin.parameters.mixPercent])).toEqual([['delay', 100]]);
    expect(space.plugins.map((plugin) => [plugin.type, plugin.parameters.mixPercent])).toEqual([['reverb', 100]]);
    // The last beat of the voice before bar 3: beat 7, half a second from 3.5 seconds into the file
    expect(flair(now, flairTracks.echo)).toEqual([[7, 3.5, 0.5]]);
    // The last bar of the drums and of the bass before bar 5
    expect(flair(now, flairTracks.space)).toEqual([[12, 2, 2], [12, 2, 2]]);
    // Nothing of the song's own was touched
    expect(own(now)).toEqual(own(before));

    // A second throw finds the tracks there, and makes none
    await call(session, 'remove_moment', { moment_id: session.moments[0]!.id });
    const reverb = await call(session, 'add_moment', { section_id: sections[1], move: 'throw', track_id: ids.Vocals, length_beats: 2, effect: 'reverb', why: 'Softer than an echo.' });
    expect(reverb.text).toContain('Reverb throw: the last 2 beats of "Vocals" before "Chorus" ring on into it.');
    const then = await project();
    expect(then.tracks.filter((track) => isFlair(track)).map((track) => track.name).sort()).toEqual(['Flair', 'Flair echo', 'Flair space']);
    expect(flair(then, flairTracks.echo)).toEqual([]);
    expect(flair(then, flairTracks.space)).toEqual([[6, 3, 1], [12, 2, 2], [12, 2, 2]]);
  }, 120000);

  test('a clip that ends a hair past the beat does not count as playing on: no move cuts or copies the sliver', async () => {
    // Clips cut on a beat have a length in seconds, rounded: they end a few millionths of a second off it. Here
    // every first clip (beats 0 to 8) reaches 16 millionths of a second into the chorus
    const before = await project();
    const off: Project = { ...before, tracks: before.tracks.map((track) => ({ ...track, clips: track.clips.map((clip) => (clip.startBeats === 0 ? { ...clip, lengthSeconds: clip.lengthSeconds + 0.000016 } : clip)) })) };
    // A drop-out of the last beat before the chorus: each clip is trimmed at its end. Not cut in three, which the
    // engine refuses within a thousandth of a second of a clip's edge
    const out = buildMove(off, { move: 'drop_out', section_id: sections[1]! });
    expect(out.apply.map((step) => step.command).filter((command) => command !== 'clip.setFades')).toEqual(['clip.trim', 'clip.trim', 'clip.trim']);
    expect(out.apply.filter((step) => step.command === 'clip.trim').map((step) => step.params.end)).toEqual([{ beats: 7 }, { beats: 7 }, { beats: 7 }]);
    // A tail of the last bar before the outro copies what plays in that bar, and the chorus's clip only: on the
    // project with the slivers as on the one without, the same steps
    const steps = (of: Project): unknown => buildMove(of, { move: 'tail', section_id: sections[2]!, track_ids: [ids.Vocals!] }, () => 'id').apply;
    expect(steps(off)).toEqual(steps(before));
    // And a lift through the chorus lifts the chorus's clip, not the one that ends where it begins
    const lift = buildMove(off, { move: 'lift', section_id: sections[1]!, track_ids: [ids.Vocals!] });
    expect(lift.apply).toHaveLength(1);
  });

  test('a move that changes next to nothing in the mix is taken out again, and the model is told why; one that is heard comes back with what it changed', async () => {
    const before = await project();
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    // Half a dB more of one of three tracks that are as loud as each other: a sixth of a dB in the mix
    const faint = await call(session, 'add_moment', { section_id: sections[1], move: 'lift', track_ids: [ids.Bass], gain_db: 0.5, why: 'A little more bass in the chorus.' });
    expect(faint.isError).toBe(true);
    expect(faint.text).toMatch(
      /^Lift: "Bass" plays 0\.5 dB louder through "Chorus"\. It was made and taken out again: in the mix it changes next to nothing over its stretch \(the level by \+0\.[0-3] dB, and most at (50|63) Hz, by \+0\.[3-6] dB; under 1 dB of level and 2\.5 dB in any part of the spectrum can not be told\)\. A moment has to be heard\. Make the move of a track that is in front at this change, or pick another move: a drop_out is always heard, and the move "made" adds a sound of its own, a riser or an impact\. The song is as it was\.$/,
    );
    expect(own(await project())).toEqual(own(before));
    expect(session.moments).toEqual([]);
    // The model goes on from there, with no word of a project it has not seen: 3 dB of it is heard
    const clear = await call(session, 'add_moment', { section_id: sections[1], move: 'lift', track_ids: [ids.Bass], gain_db: 3, why: 'The bass carries the chorus.' });
    expect(clear.isError).toBe(false);
    expect(clear.text).toMatch(/Lift: "Bass" plays 3 dB louder through "Chorus"\. In the mix it changes the level by \+[\d.]+ dB, and most at (50|63) Hz, by \+(2\.[5-9]|3(\.[0-5])?) dB\. The step into "Chorus":/);
    expect(session.moments).toHaveLength(1);

    // What the measure goes by
    const bandsHz = [63, 1000, 4000];
    const mix = (rmsDb: number | null, spectrum: number[]) => ({ dynamics: { rmsDb, crestDb: null, peakToLoudnessDb: null }, spectrum, bandsHz });
    // (A band more than 30 dB under the loudest carries nothing that is heard in the mix: what it does is not counted)
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(-20.2, [-20.4, -30.9, -55]))).toEqual({ levelDb: -0.2, bandHz: 1000, bandDb: -0.9, heard: false });
    // One that comes up from nothing to where it is heard is a change
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(-20, [-20, -30, -40]))).toMatchObject({ bandHz: 4000, bandDb: 20, heard: true });
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(-20.2, [-20.4, -33, -70]))).toMatchObject({ bandHz: 1000, bandDb: -3, heard: true });
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(-21.2, [-21.2, -31.2, -70]))).toMatchObject({ levelDb: -1.2, heard: true });
    // (The moment the owner heard nothing of: 0.7 dB of level, 1.2 dB in its strongest band)
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(-19.3, [-18.8, -30, -70]))).toMatchObject({ levelDb: 0.7, bandDb: 1.2, heard: false });
    expect(mixChange(mix(-20, [-20, -30, -70]), mix(null, [-120, -120, -120]))).toMatchObject({ levelDb: null, heard: true });
    expect(changeWords({ levelDb: -0.8, bandHz: 2500, bandDb: 4.2, heard: true })).toBe('the level by -0.8 dB, and most at 2.5 kHz, by +4.2 dB');
    expect(stretchOf(before, { move: 'drop_out', section_id: sections[1]! })).toEqual({ fromBeat: 7, toBeat: 8 });
    expect(stretchOf(before, { move: 'filter', section_id: sections[2]!, bars: 2 })).toEqual({ fromBeat: 8, toBeat: 16 });
    expect(stretchOf(before, { move: 'lift', section_id: sections[1]! })).toEqual({ fromBeat: 8, toBeat: 16 });
    expect(stretchOf(before, { move: 'tail', section_id: sections[1]! })).toBeNull();
  }, 120000);

  test('what a move adds is made to be heard: measured against the mix where it plays, and lifted when it is far under it', async () => {
    // A voice far down in the mix: its tail, made as loud as the voice is there, would be heard by no one
    await client.command('track.setVolume', { meta: user, trackId: ids.Vocals!, volumeDb: -30 });
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const quiet = await call(session, 'add_moment', { section_id: sections[2], move: 'tail', track_ids: [ids.Vocals], why: 'The voice rings out.' });
    const said = /What it added was ([\d.]+) dB under the mix there, too quiet to be heard: it was lifted ([\d.]+) dB, and is about ([\d.]+) dB under the mix now\./.exec(quiet.text);
    expect(said, quiet.text).not.toBeNull();
    const [under, lift, now] = said!.slice(1).map(Number) as [number, number, number];
    expect(under).toBeGreaterThan(heardUnderDb + 1);
    expect(lift).toBe(Math.min(mostLiftDb, Math.round((under - heardUnderDb) * 10) / 10));
    expect(now).toBeCloseTo(under - lift, 1);
    // The copy was made at the voice's own level, and stands that much higher now
    const after = await project();
    const copy = after.tracks.find((track) => track.name === flairTracks.space)!.clips[0]!;
    expect(copy.gainDb).toBeCloseTo(-30 + lift, 1);
    // It is part of the moment: put in again, it is as loud as it was made to be; and it is heard that much more
    const moment = session.moments[0]!;
    expect(stepsOf(after, moment, 'in').filter((step) => step.command === 'clip.add').map((step) => step.params.gainDb)).toEqual([copy.gainDb]);
    const sound = addedSoundOf(after, moment)!;
    expect(sound.clips).toEqual([{ clipId: copy.id, gainDb: copy.gainDb }]);
    expect(sound.trackId).toBe(after.tracks.find((track) => track.name === flairBus)!.id);
    // (The last bar before bar 5 is copied to where it is: 6 to 8 seconds, and two more while it rings)
    expect([sound.fromSeconds, sound.toSeconds]).toEqual([6, 10]);
    // The model goes on from there: the lift was the app's own step
    expect((await call(session, 'remove_moment', { moment_id: moment.id })).isError).toBeFalsy();
    expect((await project()).tracks.find((track) => track.name === flairTracks.space)!.clips).toEqual([]);

    // A limiter on the master that adds 12 dB: the sound is held against the mix as it goes into the master, so it
    // is as far under it as it was, and is lifted as much
    await client.command('plugin.insert', { meta: user, trackId: after.tracks.find((track) => track.kind === 'master')!.id, type: 'limiter', parameters: { gainDb: 12 } });
    await call(session, 'get_project');
    const again = await call(session, 'add_moment', { section_id: sections[2], move: 'tail', track_ids: [ids.Vocals], why: 'The voice rings out.' });
    const saidAgain = /What it added was ([\d.]+) dB under the mix there, too quiet to be heard: it was lifted ([\d.]+) dB/.exec(again.text);
    expect(saidAgain, again.text).not.toBeNull();
    expect(Math.abs(Number(saidAgain![1]) - under)).toBeLessThan(2);
    expect(Math.abs(Number(saidAgain![2]) - lift)).toBeLessThan(2);

    // What is heard is left as it was made; what takes nothing from a track has nothing to lift
    expect(liftToBeHeard(-14, -20.5)).toBe(0);
    expect(liftToBeHeard(-14, -22)).toBe(1);
    expect(liftToBeHeard(-14, -60)).toBe(mostLiftDb);
    expect(liftToBeHeard(null, -30)).toBe(0);
    expect(liftToBeHeard(-14, null)).toBe(0);
    expect(addedSoundOf(after, { move: 'drop_out', apply: moment.apply })).toBeNull();
  }, 120000);

  test('a glitch: the last beat or bar of a track through a device in the track itself, and out again', async () => {
    const before = await project();
    const devices = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)!.plugins.map((plugin) => [plugin.type, plugin.parameters.mode, plugin.parameters.slice, plugin.parameters.stopBeats, plugin.parameters.on]);
    const lines = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)!.automation.map((lane) => [lane.target.kind === 'parameter' ? lane.target.parameterId : lane.target.kind, lane.points.map((point) => [point.beat, point.value])]);
    const flairs = (now: Project): string[] => now.tracks.filter((track) => isFlair(track)).map((track) => track.name);
    // How loud a track is from one beat to another, as the engine measures it
    const heard = async (name: string, from: number, to: number): Promise<number> => {
      const now = await project();
      return (await measureTrack(client, user, now.tracks.find((track) => track.name === name)!.id, 'output', { from: { beats: from }, to: { beats: to } })).dynamics.rmsDb ?? -200;
    };
    const plain = await heard('Drums', 7, 8);

    // The drums have an EQ of their own: the device goes in ahead of it
    const eq = (await client.command('plugin.insert', { meta: user, trackId: ids.Drums!, type: 'eq' })).plugin.id;
    const start = await project();

    // The drums' last beat before the chorus repeats its first sixteenth
    const repeat = buildMove(start, { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', track_ids: [ids.Drums!] });
    expect(repeat.words).toBe('Glitch: "Drums" repeats a sixteenth through the last beat before "Chorus".');
    await client.command('batch.apply', { meta: user, commands: repeat.apply });
    let now = await project();
    // The device is the first of the track's effects, off but for the beat: on at beat 7, off 1.5 ms before beat 8
    expect(devices(now, 'Drums')).toEqual([['glitch', 'repeat', '1/16', 1, 0], ['eq', undefined, undefined, undefined, undefined]]);
    expect(lines(now, 'Drums')).toEqual([['on', [[7, 0], [7, 1], [7.997, 1], [7.997, 0]]]]);
    // No clip is touched and no track is made: the beat stays where its pan and its effects are
    expect(own(now)).toEqual(own(start));
    expect(flairs(now)).toEqual(flairs(start));
    // It sounds for that beat, and the rest of the track is as it was
    expect(await heard('Drums', 7, 8)).toBeGreaterThan(-60);
    expect(await heard('Drums', 8, 12)).toBeCloseTo(await heard('Drums', 0, 4), 1);
    await client.command('batch.apply', { meta: user, commands: repeat.undo });
    now = await project();
    expect(devices(now, 'Drums')).toEqual([['eq', undefined, undefined, undefined, undefined]]);
    expect(lines(now, 'Drums')).toEqual([]);
    expect(await heard('Drums', 7, 8)).toBeCloseTo(plain, 1);
    await client.command('plugin.remove', { meta: user, pluginId: eq });

    // Two tracks slow to a standstill over the bar before the outro: a tape that stops over the four beats of a bar
    const stop = buildMove(await project(), { move: 'glitch', section_id: sections[2]!, glitch: 'tape_stop', length: 'bar', track_ids: [ids.Drums!, ids.Bass!] });
    expect(stop.words).toBe('Glitch: "Drums" and "Bass" slow to a standstill over the last bar before "Outro", like a tape that is stopped.');
    await client.command('batch.apply', { meta: user, commands: stop.apply });
    now = await project();
    for (const name of ['Drums', 'Bass']) {
      expect(devices(now, name), name).toEqual([['glitch', 'tapeStop', '1/16', 4, 0]]);
      expect(lines(now, name), name).toEqual([['on', [[12, 0], [12, 1], [15.997, 1], [15.997, 0]]]]);
    }
    // It is heard as the bar begins (what the tape does to it is the engine's to test)
    expect(await heard('Drums', 12, 13)).toBeGreaterThan(-60);
    await client.command('batch.apply', { meta: user, commands: stop.undo });
    expect(own(await project())).toEqual(own(before));
    expect((await project()).tracks.flatMap((track) => track.plugins)).toEqual([]);

    // A crush, and the repeat's other slices
    const crush = buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'crush', track_id: ids.Vocals! });
    expect(crush.words).toBe('Glitch: "Vocals" is crushed to a coarse sound through the last beat before "Chorus".');
    expect(crush.apply[0]).toMatchObject({ command: 'plugin.insert', params: { trackId: ids.Vocals, type: 'glitch', index: 0, parameters: { mode: 'crush', bits: 6, holdHz: 6000, on: 0 } } });
    const eighth = buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', slice: '1/8', track_ids: [ids.Bass!] });
    expect(eighth.words).toBe('Glitch: "Bass" repeats an eighth through the last beat before "Chorus".');
    expect(eighth.apply[0]).toMatchObject({ params: { parameters: { mode: 'repeat', slice: '1/8' } } });
    expect(buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'tape_stop', track_ids: [ids.Bass!] }).apply[0]).toMatchObject({ params: { parameters: { mode: 'tapeStop', stopBeats: 1 } } });

    // What can't be
    const said = (spec: Parameters<typeof buildMove>[1]): string => {
      try {
        buildMove(before, spec);
        return 'built';
      } catch (error) {
        return error instanceof MoveError ? error.message : String(error);
      }
    };
    expect(said({ move: 'glitch', section_id: sections[1]!, track_ids: [ids.Drums!] })).toBe('A glitch needs "glitch": "repeat", "tape_stop", "crush".');
    expect(said({ move: 'glitch', section_id: sections[1]!, glitch: 'crush' })).toBe('A glitch needs "track_ids": the one to four tracks whose last beat or bar goes through it.');

    // Through the session it is a moment like the others: measured, told, and taken out again
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const added = await call(session, 'add_moment', { section_id: sections[1], move: 'glitch', glitch: 'repeat', slice: '1/32', track_ids: [ids.Drums], why: 'The drums stutter into the chorus.' });
    expect(added.isError).toBe(false);
    expect(added.text).toContain('Glitch: "Drums" repeats a thirty-second through the last beat before "Chorus".');
    now = await project();
    expect(devices(now, 'Drums')).toEqual([['glitch', 'repeat', '1/32', 1, 0]]);
    const deviceId = now.tracks.find((track) => track.name === 'Drums')!.plugins[0]!.id;

    // A moment's device is the moment: no stage sets it, moves it, bypasses it or takes it out, or puts one in by hand
    const mix = new Session({ engine: client, stage: 'mix', runId: newRunId() });
    const goal = { measure: 'band_db', of: ids.Drums, hz: 100, direction: 'up' };
    for (const commands of [
      [{ command: 'plugin.remove', params: { pluginId: deviceId } }],
      [{ command: 'plugin.bypass', params: { pluginId: deviceId, bypass: true } }],
      [{ command: 'plugin.setParameters', params: { pluginId: deviceId, parameters: { on: 1 } } }],
    ]) {
      const refused = await call(mix, 'edit_plugins', { reason: 'Out of the way.', goal, commands });
      expect(refused.isError, commands[0]!.command).toBe(true);
      expect(refused.text).toContain(`${deviceId} is the glitch of a moment at a change of section`);
    }
    const line = await call(mix, 'edit_automation', { reason: 'On all the way.', goal, commands: [{ command: 'automation.clear', params: { trackId: ids.Drums, target: { kind: 'parameter', pluginId: deviceId, parameterId: 'on' } } }] });
    expect(line.text).toContain('is the glitch of a moment');
    const byHand = await call(mix, 'edit_plugins', { reason: 'A sweep.', goal, commands: [{ command: 'plugin.insert', params: { trackId: ids.Drums, type: 'sweep' } }] });
    expect(byHand.text).toContain('"sweep" is put in by a moment at a change of section');
    const effects = (await call(mix, 'get_effect', {})).text;
    expect(effects).toContain('eq - ');
    expect(effects).not.toMatch(/^(glitch|sweep) - /m);
    expect((await call(mix, 'get_effect', { type: 'glitch' })).isError).toBe(true);
    expect(devices(await project(), 'Drums')).toEqual([['glitch', 'repeat', '1/32', 1, 0]]);

    expect((await call(session, 'remove_moment', { moment_id: /mom_[0-9a-z]{12}/.exec(added.text)![0] })).isError).toBe(false);
    expect(own(await project())).toEqual(own(before));
    expect((await project()).tracks.flatMap((track) => track.plugins)).toEqual([]);
  }, 180000);

  test('a filter: the last bar or two of a track through a filter in the track itself that closes or opens, and out again', async () => {
    const before = await project();
    const devices = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)!.plugins.map((plugin) => [plugin.type, plugin.parameters.amount, plugin.parameters.lowHz]);
    const lines = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)!.automation.map((lane) => [lane.target.kind === 'parameter' ? lane.target.parameterId : lane.target.kind, lane.points.map((point) => [point.beat, point.value])]);
    // The level of a track over a stretch: before its effects, and after
    const level = async (name: string, where: 'source' | 'output', from: number, to: number): Promise<number> => {
      const now = await project();
      return (await measureTrack(client, user, now.tracks.find((track) => track.name === name)!.id, where, { from: { beats: from }, to: { beats: to } })).dynamics.rmsDb ?? -200;
    };

    // The vocals are a tone of 1000 Hz. A filter that closes to 250 Hz over the bar before the outro lets it through
    // for the first two thirds of the bar, until it has come down to the tone, and takes it away after: over the
    // whole bar that is between half a dB and 3 dB less than went in
    const close = buildMove(before, { move: 'filter', section_id: sections[2]!, filter: 'close', track_ids: [ids.Vocals!] });
    expect(close.words).toBe('Filter: "Vocals" gets duller and duller over the last bar before "Outro", as a filter closes.');
    await client.command('batch.apply', { meta: user, commands: close.apply });
    let now = await project();
    // Open at the start of the bar, closed 6 ms before the outro, where it lets go
    expect(devices(now, 'Vocals')).toEqual([['sweep', 0, 250]]);
    expect(lines(now, 'Vocals')).toEqual([['amount', [[12, 0], [15.988, 1], [15.988, 0]]]]);
    expect(own(now)).toEqual(own(before));
    expect(now.tracks.filter((track) => isFlair(track))).toEqual([]);
    const went = await level('Vocals', 'source', 12, 16);
    const came = await level('Vocals', 'output', 12, 16);
    expect(went).toBeGreaterThan(-60);
    expect(came).toBeLessThan(went - 0.5);
    expect(came).toBeGreaterThan(went - 3);
    // In its last beat the tone is nearly gone; in the outro it is as it goes in
    expect(await level('Vocals', 'output', 14.95, 15.95)).toBeLessThan(went - 6);
    expect(await level('Vocals', 'output', 16, 20)).toBeCloseTo(await level('Vocals', 'source', 16, 20), 1);
    await client.command('batch.apply', { meta: user, commands: close.undo });
    now = await project();
    expect(own(now)).toEqual(own(before));
    expect(now.tracks.flatMap((track) => [...track.plugins, ...track.automation])).toEqual([]);

    // Two tracks open up over two bars into the chorus: the whole verse here
    const open = buildMove(await project(), { move: 'filter', section_id: sections[1]!, filter: 'open', bars: 2, track_ids: [ids.Drums!, ids.Bass!] });
    expect(open.words).toBe('Filter: "Drums" and "Bass" begin dull and clear over the last two bars before "Chorus", as a filter opens.');
    await client.command('batch.apply', { meta: user, commands: open.apply });
    now = await project();
    for (const name of ['Drums', 'Bass']) {
      expect(devices(now, name), name).toEqual([['sweep', 0, 250]]);
      expect(lines(now, name), name).toEqual([['amount', [[0, 0], [0, 1], [8, 0]]]]);
    }
    await client.command('batch.apply', { meta: user, commands: open.undo });
    expect(own(await project())).toEqual(own(before));

    // What can't be
    const said = (spec: Parameters<typeof buildMove>[1]): string => {
      try {
        buildMove(before, spec);
        return 'built';
      } catch (error) {
        return error instanceof MoveError ? error.message : String(error);
      }
    };
    expect(said({ move: 'filter', section_id: sections[1]!, track_ids: [ids.Drums!] })).toBe('A filter needs "filter": "close" or "open".');
    expect(said({ move: 'filter', section_id: sections[1]!, filter: 'open', bars: 4, track_ids: [ids.Drums!] })).toBe('For a filter "bars" is 1 or 2.');
    expect(said({ move: 'filter', section_id: sections[1]!, filter: 'close' })).toBe('A filter needs "track_ids": the one to four tracks whose last bar or two go through it.');

    // Through the session it is a moment like the others, and fitted to what the track sounds like there. The tone
    // of 1000 Hz has nothing above itself: the filter goes to its top at once, and closes from there over the bar
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const added = await call(session, 'add_moment', { section_id: sections[2], move: 'filter', filter: 'close', track_ids: [ids.Vocals], why: 'The outro is quieter: the voice closes down into it.' });
    expect(added.isError).toBe(false);
    expect(added.text).toContain('Filter: "Vocals" gets duller and duller over the last bar before "Outro", as a filter closes.');
    expect(added.text).toMatch(/The filter closes at 250 Hz on "Vocals", which takes [\d.]+ dB off what is heard of it\./);
    now = await project();
    expect(devices(now, 'Vocals')).toEqual([['sweep', 0, 250]]);
    const fitted = (lines(now, 'Vocals') as Array<[string, Array<[number, number]>]>)[0]![1];
    expect(fitted.map(([beat]) => beat)).toEqual([12, 12, 15.988, 15.988]);
    expect([fitted[0]![1], fitted[2]![1], fitted[3]![1]]).toEqual([0, 1, 0]);
    expect(fitted[1]![1]).toBeGreaterThan(0.5);
    expect(fitted[1]![1]).toBeLessThan(0.75);
    // So it is heard over the whole bar, and not in its last third only: half a bar in, the tone is well down
    const wentIn = await level('Vocals', 'source', 12, 16);
    expect(await level('Vocals', 'output', 13.9, 14.9)).toBeLessThan(wentIn - 3);

    // A tone of 100 Hz lies under where the filter closes, as a bass line does: closed as far as it goes, the filter
    // takes next to nothing that is heard. The move is not made, and the model is told why
    const unheard = await call(session, 'add_moment', { section_id: sections[1], move: 'filter', filter: 'close', track_ids: [ids.Drums], why: 'The drums close down into the chorus.' });
    expect(unheard.isError).toBe(true);
    expect(unheard.text).toMatch(/^A filter would not be heard on "Drums" \([\d.]+ dB\): closed as far as it goes, it takes that little off what is heard of it, and under 8 dB can not be told\. Its sound lies under where the filter closes, as a bass line's does\. Pick tracks with more top for the filter, or another move at this change\. Nothing was changed\.$/);
    expect((await project()).tracks.find((track) => track.name === 'Drums')!.plugins).toEqual([]);
    expect(session.moments.filter((one) => one.state !== 'dropped')).toHaveLength(1);

    // What the fit goes by: a sound that lies low gets a filter that closes lower, and one that lies under it none
    const bandsHz = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
    const sound = (levels: Record<number, number>): number[] => bandsHz.map((hz) => levels[hz] ?? -120);
    expect(filterFit(sound({ 1000: -20, 4000: -30 }), bandsHz)).toMatchObject({ closedHz: 250 });
    // (A line of bass with overtones up to 1000 Hz: closed at 250 Hz the filter takes 2.8 dB off what is heard of it,
    // at 100 Hz it takes 9; and it begins near the top of the overtones, not at 20 kHz)
    expect(filterFit(sound({ 50: -30, 63: -18, 80: -25, 125: -21, 160: -26, 200: -28, 250: -30, 315: -34, 400: -38, 500: -42, 630: -40, 800: -40, 1000: -41 }), bandsHz)).toEqual({ closedHz: 100, fromAmount: 0.696, takesDb: 9 });
    expect(filterFit(sound({ 50: -10, 63: -12 }), bandsHz).closedHz).toBeNull();
    expect(filterFit(sound({}), bandsHz)).toEqual({ closedHz: null, takesDb: null });
    expect((await call(session, 'remove_moment', { moment_id: /mom_[0-9a-z]{12}/.exec(added.text)![0] })).isError).toBe(false);
    expect(own(await project())).toEqual(own(before));
  }, 120000);

  test('a copy on a Flair track is as loud as the clip is on its own track: the faders it does not go through are in its gain', async () => {
    const before = await project();
    // The gain of every copy a move makes: one number where they are all the same
    const gains = (built: ReturnType<typeof buildMove>): number[] => [...new Set(built.apply.filter((step) => step.command === 'clip.add').map((step) => (step.params as { gainDb: number }).gainDb))];
    const drums = before.tracks.find((track) => track.id === ids.Drums)!;
    const own = drums.clips[0]!.gainDb;
    expect(gains(buildMove(before, { move: 'throw', section_id: sections[1]!, track_id: ids.Drums!, effect: 'echo' }))).toEqual([own + drums.volumeDb]);

    // The drums 9 dB down, into a bus that is 4 dB down: 13 dB in all
    const bus = (await client.command('track.create', { meta: user, kind: 'bus', name: 'Drum bus' })).track.id;
    await client.command('batch.apply', { meta: user, commands: [
      { command: 'track.setVolume', params: { trackId: ids.Drums!, volumeDb: -9 } },
      { command: 'track.setVolume', params: { trackId: bus, volumeDb: -4 } },
      { command: 'track.routeTo', params: { trackId: ids.Drums!, outputTrackId: bus } },
    ] });
    let now = await project();
    for (const spec of [
      { move: 'throw', section_id: sections[1]!, track_id: ids.Drums!, effect: 'echo' },
      { move: 'tail', section_id: sections[2]!, track_ids: [ids.Drums!] },
    ] as Array<Parameters<typeof buildMove>[1]>) expect(gains(buildMove(now, spec)), spec.move).toEqual([own - 13]);
    // A stutter's slices are clips of the track itself, at the clip's own gain: the track's faders are theirs too.
    // A glitch and a filter add no clip at all.
    expect(gains(buildMove(now, { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! }))).toEqual([own]);
    expect(gains(buildMove(now, { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', track_ids: [ids.Drums!] }))).toEqual([]);
    expect(gains(buildMove(now, { move: 'filter', section_id: sections[2]!, filter: 'close', track_ids: [ids.Drums!] }))).toEqual([]);
    // A swell is 3 dB under the sound itself
    expect(gains(buildMove(now, { move: 'swell', section_id: sections[1]!, track_id: ids.Drums! }))).toEqual([own - 16]);

    // With the Flair bus there already, and turned down by 3 dB: the copy makes up for that too
    const thrown = buildMove(now, { move: 'throw', section_id: sections[1]!, track_id: ids.Drums!, effect: 'echo' });
    await client.command('batch.apply', { meta: user, commands: thrown.apply });
    now = await project();
    await client.command('track.setVolume', { meta: user, trackId: now.tracks.find((track) => track.name === flairBus)!.id, volumeDb: -3 });
    now = await project();
    expect(gains(buildMove(now, { move: 'tail', section_id: sections[2]!, track_ids: [ids.Drums!] }))).toEqual([own - 10]);
    await client.command('track.setVolume', { meta: user, trackId: now.tracks.find((track) => track.name === flairBus)!.id, volumeDb: 0 });
    await client.command('batch.apply', { meta: user, commands: thrown.undo });

    // A stuttered beat is heard as the track is: it comes out of the drums' own bus as loud as the beat before it
    const stutter = buildMove(await project(), { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! });
    await client.command('batch.apply', { meta: user, commands: stutter.apply });
    const through = async (trackId: string, from: number): Promise<number> => (await measureTrack(client, user, trackId, 'output', { from: { beats: from }, to: { beats: from + 1 } })).dynamics.rmsDb ?? -200;
    expect(Math.abs((await through(bus, 7)) - (await through(bus, 6)))).toBeLessThan(1.5);

    // As it was
    await client.command('batch.apply', { meta: user, commands: [
      ...stutter.undo,
      { command: 'track.routeTo', params: { trackId: ids.Drums!, outputTrackId: drums.outputTrackId ?? null } },
      { command: 'track.setVolume', params: { trackId: ids.Drums!, volumeDb: drums.volumeDb } },
      { command: 'track.delete', params: { trackId: bus } },
    ] });
    expect((await project()).tracks.find((track) => track.id === ids.Drums)!.volumeDb).toBe(drums.volumeDb);
  }, 120000);

  test('a fill, a stutter and a lift, each as it says, and each out again', async () => {
    const before = await project();
    const vocals = before.parts.find((part) => part.name === 'Vocals')!;
    const spare = vocals.variants.find((variant) => variant.name === 'take 2')!;

    const fill = buildMove(before, { move: 'fill', section_id: sections[1]!, variant_id: spare.id });
    expect(fill.words).toBe('Fill: a bar of "take 2" of Vocals leads into "Chorus".');
    await client.command('batch.apply', { meta: user, commands: fill.apply });
    let now = await project();
    expect(flair(now, flairTracks.dry)).toEqual([[4, 0, 2]]);
    expect(now.tracks.find((track) => track.name === flairTracks.dry)!.clips[0]!.assetId).toBe(spare.assetId);
    await client.command('batch.apply', { meta: user, commands: fill.undo });
    expect(flair(await project(), flairTracks.dry)).toEqual([]);

    // The drums repeat the first eighth of their last beat: two copies of a quarter second, and the beat itself cut
    const stutter = buildMove(await project(), { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! });
    expect(stutter.words).toBe('Stutter: "Drums" repeats an eighth through the last beat before "Chorus".');
    await client.command('batch.apply', { meta: user, commands: stutter.apply });
    now = await project();
    // Both are clips of the drums' own track, where its effects and its pan are; nothing of it is on a Flair track
    expect(flair(now, flairTracks.dry)).toEqual([]);
    expect(flair(now, 'Drums')).toEqual([[0, 0, 3.5], [7, 3.5, 0.25], [7.5, 3.5, 0.25], [8, 0, 4], [16, 0, 4]]);
    await client.command('batch.apply', { meta: user, commands: stutter.undo });
    expect(own(await project())).toEqual(own(before));
    expect(flair(await project(), flairTracks.dry)).toEqual([]);

    // A swell: the first bar of the vocals in the chorus (beats 8 to 12, the first two seconds of the clip there),
    // turned round, in the bar before it (beats 4 to 8), 3 dB under the sound itself and fading in
    const swell = buildMove(await project(), { move: 'swell', section_id: sections[1]!, track_id: ids.Vocals! });
    expect(swell.words).toBe('Swell: the first bar of "Vocals" in "Chorus", turned round, swells up to it.');
    await client.command('batch.apply', { meta: user, commands: swell.apply });
    now = await project();
    expect(flair(now, flairTracks.dry)).toEqual([[4, 0, 2]]);
    expect(now.tracks.find((track) => track.name === flairTracks.dry)!.clips[0]).toMatchObject({ reversed: true, gainDb: -3, fadeInSeconds: 1.6, fadeOutSeconds: 0.005 });
    // The turned-round audio is made beside everything else, and a render waits for it: with it the bar before the
    // chorus is measured, and nothing is said to be silent
    for (;;) {
      const busy = await client.command('analyze.mix', { meta: user }).then(async ({ job }) => {
        let at = job;
        while (at.stage === 'running') at = (await client.command('job.status', { meta: user, jobId: at.id })).job;
        expect(at.stage).toBe('done');
        return false;
      }, (error: unknown) => {
        if ((error as { reason?: string }).reason !== 'BUSY') throw error;
        return true;
      });
      if (!busy) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await client.command('batch.apply', { meta: user, commands: swell.undo });
    expect(flair(await project(), flairTracks.dry)).toEqual([]);
    expect(own(await project())).toEqual(own(before));
    // Shorter, and in reverb: the first two beats, on the track with the reverb
    const wet = buildMove(await project(), { move: 'swell', section_id: sections[2]!, track_id: ids.Bass!, length_beats: 2, effect: 'reverb' });
    expect(wet.words).toBe('Swell: the first 2 beats of "Bass" in "Outro", turned round, swells up to it in reverb.');
    expect(wet.apply.find((step) => step.command === 'clip.add')!.params).toMatchObject({ at: { beats: 14 }, offsetSeconds: 0, lengthSeconds: 1 });
    // Into the first section nothing leads, and a track that is silent there has nothing to turn round
    expect(() => buildMove(before, { move: 'swell', section_id: sections[0]!, track_id: ids.Vocals! })).toThrow('nothing leads into it');

    // Sixteenths over two beats: eight of them
    const fine = buildMove(await project(), { move: 'stutter', section_id: sections[2]!, track_id: ids.Bass!, slice: '1/16', length_beats: 2 });
    expect(fine.apply.filter((step) => step.command === 'clip.add')).toHaveLength(8);

    const lift = buildMove(await project(), { move: 'lift', section_id: sections[1]!, track_ids: [ids.Vocals!, ids.Bass!], gain_db: 2 });
    expect(lift.words).toBe('Lift: "Vocals" and "Bass" play 2 dB louder through "Chorus".');
    await client.command('batch.apply', { meta: user, commands: lift.apply });
    now = await project();
    expect(now.tracks.find((track) => track.name === 'Vocals')!.clips.map((clip) => clip.gainDb)).toEqual([0, 2, 0]);
    expect(changesOf(now, (await client.command('analyze.mix', { meta: user }).then(async ({ job }) => {
      let at = job;
      while (at.stage === 'running') at = (await client.command('job.status', { meta: user, jobId: at.id })).job;
      return at.analysis!;
    }))).map((change) => [change.section.name, change.step! > 0.3, change.step! < -0.3])).toEqual([['Chorus', true, false], ['Outro', false, true]]);
    await client.command('batch.apply', { meta: user, commands: lift.undo });
    expect(own(await project())).toEqual(own(before));
  }, 120000);

  test('with the arrangement kept, Arrange adds the moments only; the user keeps, drops, brings back, and asks for another', async () => {
    const before = await project();
    const master = before.tracks.find((track) => track.kind === 'master')!.id;
    const runs = join(scratch, `Song ${n}`, 'runs');
    // The scripted model: a drop-out into the chorus the first time, and an echo throw when it is asked for another
    const script = (stage: Stage, run: number): FakeScript => {
      if (stage !== 'arrange') return byTheBook(stage, presets.streaming, { lead: null, master });
      const plan = [
        { name: 'get_moments', input: {} },
        run === 1
          ? { name: 'add_moment', input: { section_id: sections[1], move: 'drop_out', why: 'The chorus lands harder after a breath.' } }
          : { name: 'add_moment', input: { section_id: sections[1], move: 'throw', track_id: ids.Vocals, why: 'Softer: the last word echoes into the chorus.' } },
        { name: 'finish_stage', input: { summary: 'One moment, into the chorus.', needs_ear: ['Whether the move sounds right.'] } },
      ];
      let at = 0;
      return () => ({ calls: [plan[at++]!] });
    };
    const director = new Director({ engine: client, backend: 'fake', runsFolder: runs, script });
    expect(director.progress).toMatchObject({ arrangement: 'keep', flair: 'none', moments: [] });
    expect(director.progress.stages[1]).toMatchObject({ stage: 'arrange', status: 'skipped' });
    // With flair there is an Arrange stage after all, for the moments
    director.configure({ flair: 'little' });
    expect(director.progress.stages[1]).toMatchObject({ stage: 'arrange', status: 'todo' });
    director.configure({ flair: 'none' });
    expect(director.progress.stages[1]).toMatchObject({ stage: 'arrange', status: 'skipped' });
    director.configure({ flair: 'little' });
    director.start();
    await director.settled();
    director.approve();
    await director.settled();
    const arrange = director.progress.stages[1]!;
    expect(arrange.status).toBe('waiting');
    // The model was given the moments' instructions, and no tool that changes a clip or a section
    const sent = JSON.parse(readFileSync(join(runs, readdirSync(runs).filter((file) => file.includes('arrange')).sort()[0]!), 'utf8')).sent;
    expect(sent.prompt).toContain('Stage: Arrange, the moments only. The user keeps the arrangement');
    expect(sent.prompt).toContain('Flair: a little. Moments: once the sections stand, call `get_moments`. At up to three changes');
    expect(sent.tools.map((tool: { name: string }) => tool.name)).toEqual(['get_project', 'get_track', 'get_parts', 'get_effect', 'measure', 'compare', 'get_moments', 'add_moment', 'remove_moment', 'get_actions', 'ask_user', 'finish_stage']);
    // What an arrangement has to be is not asked of it
    expect(arrange.checks.map((check) => check.what)).not.toContain('sections from the first bar on, without gaps');

    const first = director.progress.moments[0]!;
    expect(director.progress.moments).toHaveLength(1);
    expect(first).toMatchObject({ move: 'drop_out', state: 'proposed', sectionName: 'Chorus', bar: 3 });
    expect(director.momentsOpen).toBe(true);
    const drums = async (): Promise<number[]> => (await project()).tracks.find((track) => track.name === 'Drums')!.clips.map((clip) => +clip.lengthSeconds.toFixed(3));
    expect(await drums()).toEqual([3.5, 4, 4]);

    // Kept with the project: the app opened again has it
    expect(new Director({ engine: client, backend: 'fake', runsFolder: runs, script }).progress.moments).toEqual([first]);

    await director.moment(first.id, 'keep');
    expect(director.progress.moments[0]!.state).toBe('kept');
    await director.moment(first.id, 'drop');
    expect(director.progress.moments[0]!.state).toBe('dropped');
    expect(await drums()).toEqual([4, 4, 4]);
    expect(own(await project())).toEqual(own(before));
    // …as a step of the user's, which says what it was
    const newest = (await client.command('history.list', { meta: user, limit: 1 })).entries[0]!;
    expect(newest).toMatchObject({ source: 'user', reason: 'Dropped: Drop-out: everything stops for the last beat before "Chorus".' });
    await director.moment(first.id, 'back');
    expect(director.progress.moments[0]!.state).toBe('kept');
    expect(await drums()).toEqual([3.5, 4, 4]);

    // Another: the drop-out goes, and Arrange runs again with the user's word
    await director.moment(first.id, 'another', 'softer');
    await director.settled();
    const now = director.progress;
    expect(now.stages[1]!.status).toBe('waiting');
    expect(now.moments.map((moment) => `${moment.move} ${moment.state}`)).toEqual(['drop_out dropped', 'throw proposed']);
    expect(now.chat.filter((line) => line.from === 'user').map((line) => line.words)).toEqual(['At the change into "Chorus" (bar 3) I dropped your drop-out. Try another move there, and change nothing else. My word for it: softer']);
    expect(await drums()).toEqual([4, 4, 4]);
    expect(flair(await project(), flairTracks.echo)).toEqual([[7, 3.5, 0.5]]);
    // The dropped one can't come back while another stands at its change
    await director.moment(first.id, 'back');
    expect(director.progress.moments[0]!.state).toBe('dropped');
    expect(director.progress.chat.at(-1)!.words).toBe('The change into "Chorus" has another moment now. Drop that one first.');

    // Once Arrange is approved, a moment is still the user's to keep or drop, and there is no asking for another
    director.approve();
    await director.settled();
    expect(director.momentsOpen).toBe(false);
    const second = director.progress.moments[1]!;
    await director.moment(second.id, 'another');
    expect(director.progress.moments[1]!.state).toBe('proposed');
    await director.moment(second.id, 'drop');
    expect(director.progress.moments[1]!.state).toBe('dropped');
    expect(flair(await project(), flairTracks.echo)).toEqual([]);

    // It was dropped after Mix had run. Back to before Mix: the checkpoint from after Arrange has the throw in it,
    // and the list says dropped, so it is taken out of the song again
    await director.back('mix');
    expect(director.progress.moments[1]!.state).toBe('dropped');
    expect(flair(await project(), flairTracks.echo)).toEqual([]);
    // Put in again: the Flair tracks it made the first time are still there, and are not made a second time
    await director.moment(second.id, 'back');
    expect(director.progress.moments[1]!.state).toBe('kept');
    expect(flair(await project(), flairTracks.echo)).toEqual([[7, 3.5, 0.5]]);
    expect((await project()).tracks.filter((track) => track.name === flairTracks.echo)).toHaveLength(1);

    // Back to before Arrange: the project is as it was then, and the moments are gone with it
    await director.back('arrange');
    expect(director.progress.moments).toEqual([]);
  }, 240000);

  test("a fader moved later takes the copies of its track with it; the Flair tracks' own fader does not", async () => {
    const arrange = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const thrown = await call(arrange, 'add_moment', { section_id: sections[1], move: 'throw', track_id: ids.Bass, why: 'The last note echoes into the chorus.' });
    expect(thrown.isError, thrown.text).toBe(false);
    // The moment knows which track its copy was taken from
    const moment = arrange.moments.at(-1)!;
    expect(moment.copies).toEqual([{ clipId: expect.stringMatching(/^clp_/), trackId: ids.Bass }]);
    const copy = async () => (await project()).tracks.flatMap((track) => track.clips).find((clip) => clip.id === moment.copies![0]!.clipId)!;
    const was = (await copy()).gainDb;
    const bass = (await project()).tracks.find((track) => track.id === ids.Bass)!;

    // Mix turns the bass down 4 dB: its echo would be 4 dB too loud against it, so the copy goes down with it, in
    // the same step, and the moment would put it in again as it is now
    const mix = new Session({ engine: client, stage: 'mix', runId: newRunId(), moments: arrange.moments });
    const goal = { measure: 'true_peak_db', of: 'mix', direction: 'down' };
    const steps = (await client.command('history.list', { meta: user, limit: 1 })).entries[0]!.revision;
    const down = await call(mix, 'edit_mix', { reason: 'The bass comes down four dB.', goal, commands: [{ command: 'track.setVolume', params: { trackId: ids.Bass, volumeDb: bass.volumeDb - 4 } }] });
    expect(down.isError, down.text).toBe(false);
    expect(down.text).toContain('The copy a moment made of this sound went with the fader, so it is as loud against its track as before.');
    expect((await copy()).gainDb).toBe(was - 4);
    expect((await client.command('history.list', { meta: user, limit: 1 })).entries[0]!.revision).toBe(steps + 1);
    expect(mix.moments.at(-1)!.apply.find((step) => step.command === 'clip.add')!.params.gainDb).toBe(was - 4);

    // The fader of the track the echoes are on is how loud the echoes are: nothing makes up for that
    const echo = (await project()).tracks.find((track) => track.name === flairTracks.echo)!;
    const quieter = await call(mix, 'edit_mix', { reason: 'The echoes a little down.', goal, commands: [{ command: 'track.setVolume', params: { trackId: echo.id, volumeDb: echo.volumeDb - 2 } }] });
    expect(quieter.isError, quieter.text).toBe(false);
    expect(quieter.text).not.toContain('with the fader');
    expect((await copy()).gainDb).toBe(was - 4);

    // As it was
    expect((await call(arrange, 'remove_moment', { moment_id: moment.id })).isError).toBe(false);
    await client.command('batch.apply', { meta: user, commands: [
      { command: 'track.setVolume', params: { trackId: ids.Bass!, volumeDb: bass.volumeDb } },
      { command: 'track.setVolume', params: { trackId: echo.id, volumeDb: echo.volumeDb } },
    ] });
  }, 120000);

  test('moments in the same clip come out newest first, and a lift comes off the gain the clip has by then', async () => {
    // Sections of a bar, so that two changes lie in one clip
    for (const id of sections) await client.command('section.delete', { meta: user, sectionId: id });
    const made: string[] = [];
    for (const [name, startBar, lengthBars] of [['A', 1, 1], ['B', 2, 1], ['C', 3, 2], ['D', 5, 2]] as const) made.push((await client.command('section.create', { meta: user, name, startBar, lengthBars })).section.id);
    const before = await project();
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const idOf = (text: string): string => text.match(/^mom_[0-9a-z]{12}/)![0];

    // The beat before B goes out of the middle of each first clip, and then the beat before C out of what is left of it
    const first = idOf((await call(session, 'add_moment', { section_id: made[1], move: 'drop_out', why: 'A breath before the second bar.' })).text);
    const second = idOf((await call(session, 'add_moment', { section_id: made[2], move: 'drop_out', why: 'And one before the chorus.' })).text);
    const drums = async (): Promise<number[][]> => (await project()).tracks.find((track) => track.name === 'Drums')!.clips.map((clip) => [clip.startBeats, +clip.lengthSeconds.toFixed(3)]);
    expect(await drums()).toEqual([[0, 1.5], [4, 1.5], [8, 4], [16, 4]]);

    // The older one first: refused, since the newer one's own steps count on the clip as the older one left it
    const refused = await call(session, 'remove_moment', { moment_id: first });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain(`${second} (Drop-out: everything stops for the last beat before "C".) was made after it and works in the same clip. Take that one out first`);
    expect(await drums()).toEqual([[0, 1.5], [4, 1.5], [8, 4], [16, 4]]);
    expect((await call(session, 'remove_moment', { moment_id: second })).isError).toBe(false);
    expect((await call(session, 'remove_moment', { moment_id: first })).isError).toBe(false);
    expect(own(await project())).toEqual(own(before));

    // A lift of 3 dB into D. The clip is then turned down a dB, as Mix may do, and the lift taken out: the clip
    // is a dB under where it began, not back at where it began
    const lift = idOf((await call(session, 'add_moment', { section_id: made[3], move: 'lift', track_ids: [ids.Vocals], why: 'The voice a little up for the end.' })).text);
    const clip = async () => (await project()).tracks.find((track) => track.name === 'Vocals')!.clips.find((one) => one.startBeats === 16)!;
    expect((await clip()).gainDb).toBe(3);
    await client.command('clip.setGain', { meta: user, clipId: (await clip()).id, gainDb: 2 });
    expect((await call(session, 'remove_moment', { moment_id: lift })).isError).toBe(false);
    expect((await clip()).gainDb).toBe(-1);
  }, 120000);

  test('what can not be made is said in words, and nothing is changed', async () => {
    const before = await project();
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'little' });
    const refused = async (input: Record<string, unknown>): Promise<string> => {
      const answer = await call(session, 'add_moment', { why: 'A reason of some length.', ...input });
      expect(answer.isError).toBe(true);
      return answer.text;
    };
    expect(await refused({ section_id: sections[0], move: 'drop_out' })).toBe('"Verse" is the song\'s first section: nothing leads into it. A moment sits at a change from one section to the next. Nothing was changed.');
    expect(await refused({ section_id: 'sec_000000000000', move: 'drop_out' })).toContain('There is no section sec_000000000000.');
    expect(await refused({ section_id: sections[1], move: 'throw' })).toContain('A throw needs a track of the project: there is no track (none given).');
    expect(await refused({ section_id: sections[1], move: 'throw', track_id: before.tracks.find((track) => track.kind === 'master')!.id })).toContain('A throw takes one of the song\'s own audio tracks. "Master" is a master.');
    expect(await refused({ section_id: sections[1], move: 'fill', variant_id: 'var_000000000000' })).toContain('There is no variant var_000000000000.');
    expect(await refused({ section_id: sections[1], move: 'tail', track_ids: [] })).toContain('does not fit add_moment');
    expect(await refused({ section_id: sections[1], move: 'sparkle' })).toContain('does not fit add_moment');
    await client.command('track.setLocked', { meta: user, trackId: ids.Drums!, locked: true });
    expect(await refused({ section_id: sections[1], move: 'stutter', track_id: ids.Drums })).toContain('"Drums" is left as it is by the user: a stutter would cut into it.');
    expect(await refused({ section_id: sections[1], move: 'lift', track_ids: [ids.Drums] })).toContain('"Drums" is left as it is by the user: it can\'t be lifted.');
    expect(() => buildMove(before, { move: 'nothing' as never, section_id: sections[1]! })).toThrow(MoveError);
    expect((await project()).revision).toBe(before.revision + 1);

    // "A little" on a song with two changes: two moments, and no third; a kept one is not the model's to take out
    await client.command('track.setLocked', { meta: user, trackId: ids.Drums!, locked: false });
    const kept: Moment = { id: 'mom_kept00000000', sectionId: sections[1]!, sectionName: 'Chorus', bar: 3, move: 'lift', words: 'Lift: "Vocals" plays 1.5 dB louder through "Chorus".', why: 'x', state: 'kept', stepBefore: 0, stepAfter: 1, apply: [], undo: [], revision: 0, at: '' };
    const dropped: Moment = { ...kept, id: 'mom_dropped00000', sectionId: sections[2]!, sectionName: 'Outro', bar: 5, move: 'tail', state: 'dropped' };
    const later = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'little', moments: [kept, dropped] });
    const text = (await call(later, 'get_moments')).text;
    expect(text).toContain('mom_kept00000000: Lift: "Vocals" plays 1.5 dB louder through "Chorus". Kept by the user.');
    expect(text).toContain('into "Outro" (' + sections[2] + ') · step 0.0 LU · no moment · the user dropped: tail');
    expect(text).toContain('1 of at most 2 moments are in the song: 1 more may be added.');
    expect((await call(later, 'remove_moment', { moment_id: kept.id })).text).toBe('The user has kept mom_kept00000000. It stays.');
    expect((await call(later, 'remove_moment', { moment_id: dropped.id })).text).toContain('There is no moment mom_dropped00000 in the song.');
    expect((await call(later, 'add_moment', { section_id: sections[2], move: 'drop_out', why: 'The outro after a breath.' })).isError).toBe(false);
    expect(momentsText(await project(), null, later.moments, 'little')).toContain('2 of at most 2 moments are in the song: no more may be added.');
  }, 120000);
});
