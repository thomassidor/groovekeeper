// A made-up Set with made-up audio, read, planned and run against the real engine: the project it makes, what is
// left out when a file or a clip can't be taken, and that the whole import is ordinary commands in the log.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Job, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { readLiveSet, runLiveSetImport } from '../src/index.ts';
import type { LiveSetImportResult } from '../src/index.ts';
import { bursts, writeWav } from './audio.ts';
import { audioClip, liveSet, mainTrack, midiClip, track } from './made-up.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const user = { source: 'user' } as const;

describe.skipIf(!engineProgram)('a made-up Live Set into a project, with the real engine', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let folder: string;
  let result: LiveSetImportResult;

  const projectNow = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-live-import-'));
    const live = join(scratch, 'Made-up Project');
    writeWav(join(live, 'Samples', 'clicks.wav'), bursts(4, [0.5]));
    writeWav(join(live, 'Samples', 'warped.wav'), bursts(4, [1, 2.5]));
    writeFileSync(join(live, 'Samples', 'broken.wav'), 'not audio at all');
    const sample = (name: string): { type: number; relative: string } => ({ type: 3, relative: `Samples/${name}.wav` });
    const xml = liveSet({
      tracks: [
        track({ element: 'GroupTrack', id: 40, name: 'Drums', volume: 0.5 }),
        track({
          id: 41, name: 'Clicks', groupId: 40, sends: [0.5],
          arrangement: [audioClip({ name: 'one', start: 4, end: 8, loop: { start: 0.25, end: 2.25 }, frames: 192000, sample: sample('clicks') })],
          session: [audioClip({ name: 'spare', loop: { start: 1, end: 3 }, frames: 192000, sample: sample('clicks') })],
        }),
        track({
          id: 42, name: 'Warped',
          // The file's own count: 120 bpm, then 80, then 120 again
          arrangement: [audioClip({ name: 'two', start: 12, end: 18, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 1, beats: 2 }, { seconds: 2.5, beats: 4 }, { seconds: 4, beats: 7 }], loop: { start: 1, end: 7 }, frames: 192000, sample: sample('warped') })],
        }),
        track({ id: 43, name: 'Broken', arrangement: [audioClip({ name: 'three', start: 0, end: 4, loop: { start: 0, end: 2 }, sample: sample('broken') })] }),
        track({ id: 44, name: 'Gone', arrangement: [audioClip({ name: 'four', start: 0, end: 4, loop: { start: 0, end: 2 }, sample: sample('not there') })] }),
        // Four seconds of the file in one beat: eight times as fast as recorded, which no clip of the project can be
        track({ id: 45, name: 'Fast', arrangement: [audioClip({ name: 'five', start: 20, end: 21, warped: true, markerList: [{ seconds: 0, beats: 0 }, { seconds: 4, beats: 1 }], loop: { start: 0, end: 1 }, frames: 192000, sample: sample('clicks') })] }),
        track({ element: 'MidiTrack', id: 46, name: 'Keys', arrangement: [midiClip(0)] }),
        track({ element: 'ReturnTrack', id: 47, name: 'Echo' }),
      ],
      main: mainTrack({ tempo: 100, tempoEvents: [{ time: -63072000, value: 100 }, { time: 8, value: 100 }, { time: 8, value: 120 }], volume: 0.5 }),
      locators: [{ name: 'Intro', time: 0 }, { name: 'Drop', time: 16 }],
    });
    writeFileSync(join(live, 'made-up.als'), gzipSync(xml));

    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    folder = join(scratch, 'Song');
    const summary = await readLiveSet(join(live, 'made-up.als'));
    result = await runLiveSetImport(client, summary, { projectFolder: folder, name: 'Song' });
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true });
  });

  test('the Set becomes a project: its tempo, tracks, mix, clips, variants and sections', async () => {
    const project = await projectNow();
    expect(project.revision).toBe(result.revision);
    expect(project.source).toBe('ableton');
    expect(project.tempoMap).toEqual([{ beat: 0, bpm: 100 }, { beat: 8, bpm: 120 }]);
    expect(project.timeSignature).toEqual({ numerator: 4, denominator: 4 });

    // The files are copied into the project. The one that is not audio is not among them.
    expect(project.assets.map((asset) => [asset.name, asset.lengthSeconds])).toEqual([['clicks', 4], ['warped', 4]]);
    for (const asset of project.assets) expect(existsSync(join(folder, asset.file))).toBe(true);

    const tracks = project.tracks;
    expect(tracks.map((t) => [t.kind, t.name, t.volumeDb, t.clips.length])).toEqual([
      ['bus', 'Drums', -6.021, 0], ['audio', 'Clicks', 0, 1], ['audio', 'Warped', 0, 1], ['audio', 'Broken', 0, 0], ['audio', 'Gone', 0, 0], ['audio', 'Fast', 0, 0],
      ['return', 'Echo', 0, 0], ['master', 'Master', -6.021, 0],
    ]);
    const [drums, clicks, warped] = tracks;
    expect(clicks!.outputTrackId).toBe(drums!.id);
    expect(clicks!.sends).toEqual([{ toTrackId: tracks[6]!.id, levelDb: -6.021 }]);
    expect(clicks!.clips[0]).toMatchObject({ startBeats: 4, offsetSeconds: 0.25, lengthSeconds: 2, stretch: null });
    // Beats 1 to 7 of the file's own count are seconds 0.5 to 4 of it
    expect(warped!.clips[0]).toMatchObject({ startBeats: 12, offsetSeconds: 0.5, lengthSeconds: 3.5 });
    expect(warped!.clips[0]!.stretch).toEqual({ markers: [{ seconds: 0, beats: 0 }, { seconds: 1, beats: 2 }, { seconds: 2.5, beats: 4 }, { seconds: 4, beats: 7 }], pitchSemitones: 0 });

    // Every audio track plays a part; the clip of Session View is a variant of its track's part
    expect(project.parts.map((part) => [part.name, part.variants.map((v) => [v.name, v.offsetSeconds, v.lengthSeconds])])).toEqual([
      ['Clicks', [['spare', 1, 2]]], ['Warped', []], ['Broken', []], ['Gone', []], ['Fast', []],
    ]);
    expect(clicks!.partId).toBe(project.parts[0]!.id);
    expect(project.sections.map((s) => [s.name, s.startBar, s.lengthBars])).toEqual([['Intro', 1, 4], ['Drop', 5, 2]]);   // the Set's last clip ends in bar 6
  });

  test('what could not be taken is left out and listed; the report is kept with the project', async () => {
    const project = await projectNow();
    expect(project.importReport).toEqual(result.report);
    expect(result.refused.map((entry) => entry.step.item.name)).toEqual(['Fast › five']);

    const leftOut = result.report.leftOut.map((entry) => `${entry.kind} ${entry.name}: ${entry.note}`);
    expect(leftOut.filter((line) => line.startsWith('track '))).toEqual([
      'track Keys: A MIDI track: it has to be audio first. Freeze and Flatten it in Live, or export it from Live and import the Set again with the exported files ("Set plus stems").',
    ]);
    expect(leftOut.find((line) => line.startsWith('file broken.wav'))).toMatch(/^file broken\.wav: It could not be read: .*can't be read as audio.* 1 clip on "Broken" is left out\.$/);
    expect(leftOut).toContain('file not there.wav: Missing: it is not where the Set says. 1 clip on "Gone" is left out.');
    expect(leftOut.find((line) => line.startsWith('clip Fast › five'))).toMatch(/^clip Fast › five: It could not be imported: .*Between a quarter and four times is possible\.$/);

    expect(result.report.carriedOver.map((entry) => `${entry.kind} ${entry.name}: ${entry.note}`)).toEqual([
      'tempo : 100 to 120 bpm, in 4/4',
      'track Drums: A group in Live: a bus here',
      'track Clicks: An audio track, with 1 clip and 1 variant',
      'track Warped: An audio track, with 1 clip',
      'track Broken: An audio track',
      'track Gone: An audio track',
      'track Fast: An audio track',
      'track Echo: A return track',
      'sends Clicks: 1 send to return tracks',
      'section Intro: Bars 1 to 4',
      'section Drop: Bars 5 to 6',
      'master : The main track\'s volume: \u22126.0 dB',
    ]);
  });

  test('it plays: the render runs to the end of the last clip', async () => {
    // The warped clip's audio is still being stretched when the import is done: the render waits for it
    const { job } = await client.renderWhenReady({ meta: user });
    let now: Job = job;
    for (let waited = 0; now.stage === 'running' && waited < 30000; waited += 20) {
      await sleep(20);
      now = (await client.command('job.status', { meta: user, jobId: job.id })).job;
    }
    expect(now.stage).toBe('done');
    expect(now.warnings).toEqual([]);
    // Beat 18: eight beats at 100 bpm and ten at 120
    expect(now.result!.seconds).toBeCloseTo(4.8 + 5, 2);
  });

  test('the import is commands in the log, all marked as the import, and can be undone', async () => {
    const lines = readFileSync(join(folder, 'commands.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { command: string; params: { meta: { source: string } } });
    expect(lines[0]!.command).toBe('project.create');
    expect(lines.at(-1)!.command).toBe('project.setImportReport');
    expect(new Set(lines.slice(1, -1).map((line) => line.command))).toEqual(new Set(['batch.apply']));
    expect(lines.every((line) => line.params.meta.source === 'import')).toBe(true);

    await client.command('history.undo', { meta: user });
    expect((await projectNow()).importReport).toBeNull();
    await client.command('history.redo', { meta: user });
    expect((await projectNow()).importReport).toEqual(result.report);
  });

  test('asked to stop on the way, the import sends nothing more and ends; asked before it began, it sends nothing at all', async () => {
    const summary = await readLiveSet(join(scratch, 'Made-up Project', 'made-up.als'));
    const stopper = new AbortController();
    const sent: string[] = [];
    // The engine as ever, but for this: the moment the first files are sent to it, the import is asked to stop
    const watched = {
      command: ((name: never, params: never) => {
        sent.push(name);
        if (name === 'batch.apply') stopper.abort();
        return client.command(name, params);
      }) as EngineClient['command'],
    };
    await expect(runLiveSetImport(watched, summary, { projectFolder: join(scratch, 'Stopped'), name: 'Stopped' }, undefined, stopper.signal)).rejects.toMatchObject({ name: 'AbortError' });
    // The batch that was on its way is the last thing sent. It was refused as a whole for the file that is no
    // audio, and no file was tried by itself after that: the project is there, with nothing in it.
    expect(sent).toEqual(['project.create', 'batch.apply']);
    const project = await projectNow();
    expect(project.name).toBe('Stopped');
    expect(project.assets).toEqual([]);
    expect(project.tracks.map((one) => one.kind)).toEqual(['master']);
    expect(project.importReport).toBeNull();

    sent.length = 0;
    await expect(runLiveSetImport(watched, summary, { projectFolder: join(scratch, 'Never'), name: 'Never' }, undefined, stopper.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(sent).toEqual([]);
    expect(existsSync(join(scratch, 'Never'))).toBe(false);
    expect((await projectNow()).name).toBe('Stopped');
  });
});
