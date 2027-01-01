// The Arrange stage against the real engine: the check of milestone 7 for a folder of recordings (four roles, three
// variants each, become a whole song), and what the stage holds whatever the model sends.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readLiveSet, runLiveSetImport } from '../../ableton-import/src/index.ts';
import { audioClip, liveSet, track } from '../../ableton-import/test/made-up.ts';
import { listFiles, propose, runFileImport } from '../../file-import/src/index.ts';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { Director, presets, Session, newRunId } from '../src/index.ts';
import { partsText } from '../src/say.ts';
import { arrangePlan, byTheBook } from '../src/scripted.ts';
import { call, user, writeSound } from './song.ts';

describe.skipIf(!engineProgram)('the Arrange stage', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let n = 0;
  let folder: string;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-arrange-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    // Four roles, three recordings of each: tones, four seconds long, each role in a register of its own
    const roles: Array<[string, number]> = [['Drums', 100], ['Bass', 63], ['Guitar', 400], ['Vocals', 1000]];
    for (const [role, hz] of roles) {
      mkdirSync(join(scratch, 'recordings', role), { recursive: true });
      for (let take = 1; take <= 3; take++) writeSound(join(scratch, 'recordings', role, `take ${take}.wav`), 4, (t) => 0.1 * Math.sin(2 * Math.PI * hz * (1 + take / 20) * t));
    }
  });

  // A project of its own for every test, from the same folder
  beforeEach(async () => {
    n += 1;
    folder = join(scratch, `Song ${n}`);
    const files = listFiles(join(scratch, 'recordings'));
    await runFileImport(client, propose(files), { root: join(scratch, 'recordings'), projectFolder: folder, name: `Song ${n}`, bpm: 120 });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('a folder with four roles and three variants each becomes a whole song, stage by stage', async () => {
    const before = await project();
    expect(before.parts.map((part) => `${part.name} ${part.variants.length}`)).toEqual(['Bass 3', 'Drums 3', 'Guitar 3', 'Vocals 3']);
    expect(before.sections).toEqual([]);
    const ids = {
      lead: before.tracks.find((track) => track.name === 'Vocals')!.id,
      master: before.tracks.find((track) => track.kind === 'master')!.id,
      faders: before.tracks.filter((track) => track.kind === 'audio').map((track) => ({ trackId: track.id, volumeDb: track.volumeDb })),
      arrange: arrangePlan(before),
    };
    const director = new Director({ engine: client, backend: 'fake', runsFolder: join(folder, 'runs'), script: (stage) => byTheBook(stage, presets.streaming, ids) });
    expect(director.progress.stages.map((one) => `${one.stage} ${one.status}`)).toEqual(['prepare todo', 'arrange skipped', 'mix todo', 'master todo']);
    director.configure({ mode: 'finish', arrangement: 'new' });
    expect(director.progress.stages[1]).toMatchObject({ stage: 'arrange', status: 'todo' });
    director.start();
    await director.settled();

    const progress = director.progress;
    expect(progress.stages.map((one) => `${one.stage} ${one.status}`)).toEqual(['prepare done', 'arrange done', 'mix done', 'master done']);
    const arrange = progress.stages[1]!;
    expect(arrange.actions.map((action) => action.outcome)).toEqual(['kept', 'kept', 'kept', 'kept']);
    expect(arrange.checks.filter((check) => check.must).map((check) => [check.what, check.ok])).toEqual([
      ['nothing clips', true],
      ['sections from the first bar on, without gaps', true],
      ['no section is silent', true],
      ['what is chosen is on the timeline', true],
    ]);
    expect(arrange.checks.find((check) => check.what === 'variants left unused')!.words).toBe('Left unused: Guitar: take 3; Vocals: take 1; Vocals: take 2.');
    expect(arrange.unfinished).toBeNull();

    // The song: four sections of two bars, fewer parts at its ends, and another variant from section to section
    const after = await project();
    expect(after.sections.map((section) => `${section.name} ${section.startBar}+${section.lengthBars}: ${section.choices.length}`)).toEqual(['Intro 1+2: 2', 'Verse 3+2: 3', 'Chorus 5+2: 4', 'Outro 7+2: 2']);
    const bass = after.parts.find((part) => part.name === 'Bass')!;
    expect(after.sections.map((section) => bass.variants.find((variant) => variant.id === section.choices.find((choice) => choice.partId === bass.id)?.variantId)?.name)).toEqual(['take 1', 'take 2', 'take 3', 'take 1']);
    const bassTrack = after.tracks.find((track) => track.partId === bass.id)!;
    expect(bassTrack.clips.map((clip) => [clip.startBeats, clip.fadeInSeconds, clip.fadeOutSeconds])).toEqual([[0, 0.01, 0.01], [8, 0.01, 0.01], [16, 0.01, 0.01], [24, 0.01, 0.01]]);
    expect(after.checkpoints.map((one) => one.name)).toEqual(['Before the AI', 'After Prepare', 'After Arrange', 'After Mix', 'After Master']);
    // …and the master of it lands on the target
    expect(progress.stages[3]!.checks.filter((check) => check.must).every((check) => check.ok)).toBe(true);
    // The model was told what there is to choose from, and whether to keep what is there
    const text = partsText(before);
    expect(text).toContain('"Bass" · role bass · plays on track trk_');
    expect(text).toContain('Used nowhere: Bass: take 2; Bass: take 3; Drums: take 2;');
  }, 240000);

  test('a Live Set with only Session View clips becomes a whole song', async () => {
    // A made-up Set: four audio tracks, three clips in the slots of each, and nothing in Arrangement View
    const live = join(scratch, 'Made-up Set');
    const names: Array<[string, number]> = [['Drums', 100], ['Bass', 63], ['Guitar', 400], ['Vocals', 1000]];
    mkdirSync(join(live, 'Samples'), { recursive: true });
    const tracks = names.map(([name, hz], i) => {
      const session = [1, 2, 3].map((take) => {
        writeSound(join(live, 'Samples', `${name} ${take}.wav`), 4, (t) => 0.1 * Math.sin(2 * Math.PI * hz * (1 + take / 20) * t));
        return audioClip({ name: `idea ${take}`, loop: { start: 0, end: 4 }, frames: 192000, sample: { type: 3, relative: `Samples/${name} ${take}.wav` } });
      });
      return track({ id: 60 + i, name, session });
    });
    writeFileSync(join(live, 'made-up.als'), gzipSync(liveSet({ tracks })));
    const target = join(scratch, 'From a Set');
    await runLiveSetImport(client, await readLiveSet(join(live, 'made-up.als')), { projectFolder: target, name: 'From a Set' });

    const before = await project();
    expect(before.parts.map((part) => `${part.name} ${part.variants.length}`)).toEqual(['Drums 3', 'Bass 3', 'Guitar 3', 'Vocals 3']);
    expect(before.tracks.flatMap((one) => one.clips)).toEqual([]);
    const ids = {
      lead: before.tracks.find((one) => one.name === 'Vocals')!.id,
      master: before.tracks.find((one) => one.kind === 'master')!.id,
      arrange: arrangePlan(before),
    };
    const director = new Director({ engine: client, backend: 'fake', runsFolder: join(target, 'runs'), script: (stage) => byTheBook(stage, presets.streaming, ids) });
    director.configure({ mode: 'finish', arrangement: 'new' });
    director.start();
    await director.settled();

    const progress = director.progress;
    // Each step was measured against nothing: an empty timeline, then a section in which nothing sounded yet
    expect(progress.stages[1]!.actions.map((action) => [action.outcome, action.before, action.after !== null])).toEqual([['kept', null, true], ['kept', null, true], ['kept', null, true], ['kept', null, true]]);
    expect(progress.stages.map((one) => `${one.stage} ${one.status}`)).toEqual(['prepare done', 'arrange done', 'mix done', 'master done']);
    expect(progress.stages[0]!.checks.map((check) => check.words)).toEqual(['Nothing is on the timeline yet. Levels are checked once the arrangement is built.']);
    expect(progress.stages[1]!.checks.filter((check) => check.must).every((check) => check.ok)).toBe(true);
    expect(progress.stages[3]!.checks.filter((check) => check.must).every((check) => check.ok)).toBe(true);
    const after = await project();
    expect(after.sections.map((section) => `${section.name} ${section.startBar}+${section.lengthBars}: ${section.choices.length}`)).toEqual(['Intro 1+2: 2', 'Verse 3+2: 3', 'Chorus 5+2: 4', 'Outro 7+2: 2']);
    expect(after.tracks.filter((one) => one.partId).map((one) => one.clips.length)).toEqual([4, 4, 2, 1]);
  }, 240000);

  test('with flair, the check names a section that comes back as a copy; without, it does not speak of it', async () => {
    const before = await project();
    // Two verses of two bars, and every track plays in the second what it plays in the first
    const adds = before.tracks.filter((track) => track.clips.length).map((track) => ({ command: 'clip.add' as const, params: { trackId: track.id, assetId: track.clips[0]!.assetId, at: { bar: 3 }, lengthSeconds: track.clips[0]!.lengthSeconds } }));
    expect(adds).toHaveLength(4);
    await client.command('batch.apply', { meta: user, commands: adds as never });
    await client.command('section.create', { meta: user, name: 'Verse 1', startBar: 1, lengthBars: 2 });
    await client.command('section.create', { meta: user, name: 'Verse 2', startBar: 3, lengthBars: 2 });

    const repeat = async (flair?: 'none' | 'little' | 'plenty') => (await new Session({ engine: client, stage: 'arrange', runId: newRunId(), ...(flair ? { flair } : {}) }).checks()).find((check) => check.what === 'a section that comes back differs');
    expect(await repeat()).toBeUndefined();
    expect(await repeat('none')).toBeUndefined();
    // Said, and not held against the stage: whether a copy is right is for the model and the user
    expect(await repeat('little')).toEqual({ what: 'a section that comes back differs', ok: false, must: false, words: '"Verse 2" plays just what "Verse 1" plays.' });

    // The bass is held back a bar in the second verse: no copy
    const bass = (await project()).tracks.find((track) => track.name === 'Bass')!;
    await client.command('clip.move', { meta: user, clipId: bass.clips.find((clip) => clip.startBeats === 8)!.id, at: { bar: 4 } });
    expect(await repeat('plenty')).toEqual({ what: 'a section that comes back differs', ok: true, must: false, words: 'No section is a copy of the one before it of its kind.' });
  }, 120000);

  test('whatever the model sends: a stretch beyond the limit needs a reason, and a choice without its clip does not finish', async () => {
    const before = await project();
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId() });
    const tools = session.tools().map((tool) => tool.name);
    expect(tools).toEqual(['get_project', 'get_track', 'get_parts', 'get_effect', 'measure', 'compare', 'get_actions', 'edit_clips', 'edit_sections', 'ask_user', 'finish_stage']);
    const bass = before.parts.find((part) => part.name === 'Bass')!;
    const drums = before.parts.find((part) => part.name === 'Drums')!;
    const clip = before.tracks.find((track) => track.partId === bass.id)!.clips[0]!;
    const goal = { measure: 'problems', of: 'mix', direction: 'down' };

    const far = await call(session, 'edit_clips', { reason: 'The bass is made to last three bars.', goal, commands: [{ command: 'clip.setStretch', params: { clipId: clip.id, stretch: { timeRatio: 1.5 } } }] });
    expect(far).toMatchObject({ isError: true });
    expect(far.text).toContain('stretched to 1.50 of its length (the limit is 8% either way)');
    expect((await project()).revision).toBe(before.revision);

    // A variant of another part is refused by the engine, in its own words
    await call(session, 'edit_sections', { reason: 'One section holds the whole song.', goal, commands: [{ command: 'section.create', params: { name: 'All', startBar: 1, lengthBars: 2, id: 'sec_all000000000' } }] });
    const wrong = await call(session, 'edit_sections', { reason: 'The bass plays the drums\u2019 take.', goal, commands: [{ command: 'section.choose', params: { sectionId: 'sec_all000000000', partId: bass.id, variantId: drums.variants[0]!.id } }] });
    expect(wrong).toMatchObject({ isError: true });
    expect(wrong.text).toContain('is not one of the part "Bass"');

    // Chosen, and not on the timeline: the stage is not finished
    const chosen = await call(session, 'edit_sections', { reason: 'The bass plays its third take.', goal, commands: [{ command: 'section.choose', params: { sectionId: 'sec_all000000000', partId: bass.id, variantId: bass.variants[2]!.id } }] });
    expect(chosen.isError).toBeFalsy();
    const early = await call(session, 'finish_stage', { summary: 'One section, with the third take of the bass.', needs_ear: ['Whether it holds together.'] });
    expect(early).toMatchObject({ isError: true });
    expect(early.text).toContain('Chosen and not placed with a clip that begins in its section: "take 3" of Bass in "All".');
    expect(session.ended).toBeNull();
    expect(await call(session, 'get_parts', {})).toMatchObject({ text: expect.stringContaining('"take 3" · file ') });
  }, 120000);
});
