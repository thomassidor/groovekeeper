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
import { buildMove, changesOf, flairBus, flairTracks, isFlair, momentsText, mostMoments, MoveError, type Moment } from '../src/moments.ts';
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
    expect(added.text).toMatch(/^mom_[0-9a-z]{12} is in\. Drop-out: everything stops for the last beat before "Chorus"\. The step into "Chorus": 0\.0 LU before, \+\d+\.\d LU with it\. The user will keep it or drop it\.$/);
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

  test('a glitch: the last beat or bar of a track through the device, on a Flair track for what it does, and out again', async () => {
    const before = await project();
    const device = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)?.plugins.map((plugin) => [plugin.type, plugin.parameters.mode, plugin.parameters.slice, plugin.parameters.stopBeats]);
    // How loud a track is from one beat to another, as the engine measures it
    const heard = async (name: string, from: number, to: number): Promise<number | null> => {
      const now = await project();
      return (await measureTrack(client, user, now.tracks.find((track) => track.name === name)!.id, 'output', { from: { beats: from }, to: { beats: to } })).loudness.momentaryMaxLufs;
    };

    // The drums' last beat before the chorus repeats its first sixteenth
    const repeat = buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', track_ids: [ids.Drums!] });
    expect(repeat.words).toBe('Glitch: "Drums" repeats a sixteenth through the last beat before "Chorus".');
    await client.command('batch.apply', { meta: user, commands: repeat.apply });
    let now = await project();
    // The beat is on a track of the device's, which plays into the Flair bus, and is cut from the drums
    expect(flair(now, flairTracks.repeat16)).toEqual([[7, 3.5, 0.5]]);
    expect(device(now, flairTracks.repeat16)).toEqual([['glitch', 'repeat', '1/16', 1]]);
    expect(now.tracks.find((track) => track.name === flairTracks.repeat16)!.outputTrackId).toBe(now.tracks.find((track) => track.name === flairBus)!.id);
    expect(isFlair(now.tracks.find((track) => track.name === flairTracks.repeat16)!)).toBe(true);
    expect(now.tracks.find((track) => track.name === 'Drums')!.clips.map((clip) => +clip.lengthSeconds.toFixed(3))).toEqual([3.5, 4, 4]);
    // The device sounds for that beat, and only then
    expect(await heard(flairTracks.repeat16, 6, 8)).toBeGreaterThan(-60);
    const silent = await heard(flairTracks.repeat16, 8, 12);
    expect(silent === null || silent < -100).toBe(true);
    await client.command('batch.apply', { meta: user, commands: repeat.undo });
    expect(own(await project())).toEqual(own(before));
    expect(flair(await project(), flairTracks.repeat16)).toEqual([]);

    // Two tracks slow to a standstill over the bar before the outro: a tape that stops over the four beats of a bar
    const stop = buildMove(await project(), { move: 'glitch', section_id: sections[2]!, glitch: 'tape_stop', length: 'bar', track_ids: [ids.Drums!, ids.Bass!] });
    expect(stop.words).toBe('Glitch: "Drums" and "Bass" slow to a standstill over the last bar before "Outro", like a tape that is stopped.');
    await client.command('batch.apply', { meta: user, commands: stop.apply });
    now = await project();
    expect(flair(now, flairTracks.stopBar)).toEqual([[12, 2, 2], [12, 2, 2]]);
    expect(device(now, flairTracks.stopBar)).toEqual([['glitch', 'tapeStop', '1/16', 4]]);
    // It is heard as the bar begins, and stands still before the bar is over
    expect(await heard(flairTracks.stopBar, 12, 14)).toBeGreaterThan(-60);
    await client.command('batch.apply', { meta: user, commands: stop.undo });
    expect(own(await project())).toEqual(own(before));

    // A crush, and the repeat's other slices, each on its own track
    expect(buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'crush', track_id: ids.Vocals! }).words).toBe('Glitch: "Vocals" is crushed to a coarse sound through the last beat before "Chorus".');
    const eighth = buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', slice: '1/8', track_ids: [ids.Bass!] });
    expect(eighth.words).toBe('Glitch: "Bass" repeats an eighth through the last beat before "Chorus".');
    expect(JSON.stringify(eighth.apply)).toContain(`"name":"${flairTracks.repeat8}"`);
    expect(JSON.stringify(buildMove(before, { move: 'glitch', section_id: sections[1]!, glitch: 'tape_stop', track_ids: [ids.Bass!] }).apply)).toContain(`"name":"${flairTracks.stopBeat}"`);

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
    expect(flair(await project(), flairTracks.repeat32)).toEqual([[7, 3.5, 0.5]]);
    expect((await call(session, 'remove_moment', { moment_id: /mom_[0-9a-z]{12}/.exec(added.text)![0] })).isError).toBe(false);
    expect(own(await project())).toEqual(own(before));
  }, 120000);

  test('a filter: the last bar or two of a track through a filter that closes or opens, and out again', async () => {
    const before = await project();
    const device = (now: Project, name: string): unknown => now.tracks.find((track) => track.name === name)?.plugins.map((plugin) => [plugin.type, plugin.parameters.direction, plugin.parameters.beats, plugin.parameters.lowHz]);
    // The level of a track over the bar before the outro: before its device, and after
    const level = async (name: string, where: 'source' | 'output'): Promise<number> => {
      const now = await project();
      return (await measureTrack(client, user, now.tracks.find((track) => track.name === name)!.id, where, { from: { beats: 12 }, to: { beats: 16 } })).dynamics.rmsDb ?? -200;
    };

    // The vocals are a tone of 1000 Hz. A filter that closes to 250 Hz over the bar before the outro lets it through
    // for the first two thirds of the bar, until it has come down to the tone, and takes it away after: over the
    // whole bar that is between half a dB and 3 dB less than went in
    const close = buildMove(before, { move: 'filter', section_id: sections[2]!, filter: 'close', track_ids: [ids.Vocals!] });
    expect(close.words).toBe('Filter: "Vocals" gets duller and duller over the last bar before "Outro", as a filter closes.');
    await client.command('batch.apply', { meta: user, commands: close.apply });
    let now = await project();
    expect(flair(now, flairTracks.close1)).toEqual([[12, 2, 2]]);
    expect(device(now, flairTracks.close1)).toEqual([['sweep', 'close', 4, 250]]);
    expect(now.tracks.find((track) => track.name === flairTracks.close1)!.outputTrackId).toBe(now.tracks.find((track) => track.name === flairBus)!.id);
    expect(now.tracks.find((track) => track.name === 'Vocals')!.clips.map((clip) => +clip.lengthSeconds.toFixed(3))).toEqual([4, 2, 4]);
    const went = await level(flairTracks.close1, 'source');
    const came = await level(flairTracks.close1, 'output');
    expect(went).toBeGreaterThan(-60);
    expect(came).toBeLessThan(went - 0.5);
    expect(came).toBeGreaterThan(went - 3);
    await client.command('batch.apply', { meta: user, commands: close.undo });
    expect(own(await project())).toEqual(own(before));

    // Two tracks open up over two bars into the chorus: the whole verse here
    const open = buildMove(await project(), { move: 'filter', section_id: sections[1]!, filter: 'open', bars: 2, track_ids: [ids.Drums!, ids.Bass!] });
    expect(open.words).toBe('Filter: "Drums" and "Bass" begin dull and clear over the last two bars before "Chorus", as a filter opens.');
    await client.command('batch.apply', { meta: user, commands: open.apply });
    now = await project();
    expect(flair(now, flairTracks.open2)).toEqual([[0, 0, 4], [0, 0, 4]]);
    expect(device(now, flairTracks.open2)).toEqual([['sweep', 'open', 8, 250]]);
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

    // Through the session it is a moment like the others
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'plenty' });
    const added = await call(session, 'add_moment', { section_id: sections[2], move: 'filter', filter: 'close', track_ids: [ids.Drums], why: 'The outro is quieter: the drums close down into it.' });
    expect(added.isError).toBe(false);
    expect(added.text).toContain('Filter: "Drums" gets duller and duller over the last bar before "Outro", as a filter closes.');
    expect((await call(session, 'remove_moment', { moment_id: /mom_[0-9a-z]{12}/.exec(added.text)![0] })).isError).toBe(false);
    expect(own(await project())).toEqual(own(before));
  }, 120000);

  test('a copy on a Flair track is as loud as the clip is on its own track: the faders it does not go through are in its gain', async () => {
    const before = await project();
    // The gain of every copy a move makes: one number where they are all the same
    const gains = (built: ReturnType<typeof buildMove>): number[] => [...new Set(built.apply.filter((step) => step.command === 'clip.add').map((step) => (step.params as { gainDb: number }).gainDb))];
    const drums = before.tracks.find((track) => track.id === ids.Drums)!;
    const own = drums.clips[0]!.gainDb;
    expect(gains(buildMove(before, { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! }))).toEqual([own + drums.volumeDb]);

    // The drums 9 dB down, into a bus that is 4 dB down: 13 dB in all
    const bus = (await client.command('track.create', { meta: user, kind: 'bus', name: 'Drum bus' })).track.id;
    await client.command('batch.apply', { meta: user, commands: [
      { command: 'track.setVolume', params: { trackId: ids.Drums!, volumeDb: -9 } },
      { command: 'track.setVolume', params: { trackId: bus, volumeDb: -4 } },
      { command: 'track.routeTo', params: { trackId: ids.Drums!, outputTrackId: bus } },
    ] });
    let now = await project();
    for (const spec of [
      { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! },
      { move: 'glitch', section_id: sections[1]!, glitch: 'repeat', track_ids: [ids.Drums!] },
      { move: 'filter', section_id: sections[2]!, filter: 'close', track_ids: [ids.Drums!] },
      { move: 'throw', section_id: sections[1]!, track_id: ids.Drums!, effect: 'echo' },
    ] as Array<Parameters<typeof buildMove>[1]>) expect(gains(buildMove(now, spec)), spec.move).toEqual([own - 13]);
    // A swell is 3 dB under the sound itself
    expect(gains(buildMove(now, { move: 'swell', section_id: sections[1]!, track_id: ids.Drums! }))).toEqual([own - 16]);

    // With the Flair bus there already, and turned down by 3 dB: the copy makes up for that too
    const stutter = buildMove(now, { move: 'stutter', section_id: sections[1]!, track_id: ids.Drums! });
    await client.command('batch.apply', { meta: user, commands: stutter.apply });
    now = await project();
    await client.command('track.setVolume', { meta: user, trackId: now.tracks.find((track) => track.name === flairBus)!.id, volumeDb: -3 });
    now = await project();
    expect(gains(buildMove(now, { move: 'glitch', section_id: sections[2]!, glitch: 'crush', track_ids: [ids.Drums!] }))).toEqual([own - 10]);
    await client.command('track.setVolume', { meta: user, trackId: now.tracks.find((track) => track.name === flairBus)!.id, volumeDb: 0 });

    // And it is heard so: the beat that the stutter took over is as loud in the mix as the beat before it was
    // The drums alone come out of their bus; the stuttered beat comes out of the Flair bus
    const through = async (trackId: string, from: number): Promise<number> => (await measureTrack(client, user, trackId, 'output', { from: { beats: from }, to: { beats: from + 1 } })).dynamics.rmsDb ?? -200;
    expect(Math.abs((await through(now.tracks.find((track) => track.name === flairBus)!.id, 7)) - (await through(bus, 6)))).toBeLessThan(3);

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
    expect(flair(now, flairTracks.dry)).toEqual([[7, 3.5, 0.25], [7.5, 3.5, 0.25]]);
    expect(now.tracks.find((track) => track.name === 'Drums')!.clips.map((clip) => +clip.lengthSeconds.toFixed(3))).toEqual([3.5, 4, 4]);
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

    // Back to before Arrange: the project is as it was then, and the moments are gone with it
    await director.back('arrange');
    expect(director.progress.moments).toEqual([]);
  }, 240000);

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
