// A project that is not at the tempo its recordings were made at: when that is clear from the clips' warp markers,
// and that Prepare can put the project at their tempo, against the real engine.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, recordedTempo, Session, tempoWords, type Stage } from '../src/index.ts';
import { flairTracks } from '../src/moments.ts';
import { songSeconds } from '../src/say.ts';
import { call, makeSong, user, type Song } from './song.ts';

/** A project of clips, each with the tempo its markers say (or none) and its length. */
const made = (bpm: number, clips: Array<[number | null, number]>, more: { points?: number; kind?: string; name?: string } = {}): Pick<Project, 'tempoMap' | 'tracks'> =>
  ({
    tempoMap: Array.from({ length: more.points ?? 1 }, (_, i) => ({ beat: i * 16, bpm })),
    tracks: [
      {
        kind: more.kind ?? 'audio',
        name: more.name ?? 'Drums',
        clips: clips.map(([says, seconds]) => ({ lengthSeconds: seconds, ...(says ? { stretch: { markers: [{ beats: 4, seconds: 1 }, { beats: 4 + (says / 60) * 10, seconds: 11 }] } } : {}) })),
      },
    ],
  }) as never;

describe('the tempo of the recordings against the tempo of the project', () => {
  test('clear where nearly all the audio says one tempo and the project is at another', () => {
    const found = recordedTempo(made(84, [[174, 400], [173.8, 26], [174.1, 8]])).tempo!;
    expect(found).toMatchObject({ bpm: 174, projectBpm: 84 });
    expect(found.speed).toBeCloseTo(84 / 174, 6);
    expect(found.share).toBe(1);
    expect(tempoWords(found)).toBe("The recordings were made at 174 bpm (their warp markers say so, for 100% of the audio), and the project is at 84: they play slowed to 0.48 of their speed, and the project's bars are not the music's bars.");
    expect(tempoWords(recordedTempo(made(150, [[100, 60]])).tempo!)).toContain('they play sped up to 1.5 times their speed');
    // A hundredth is as exact as it gets, and a sliver of another tempo does not count
    expect(recordedTempo(made(84, [[120.004, 300], [97, 20]])).tempo).toMatchObject({ bpm: 120 });
  });

  test('not clear, and left alone: loops at tempos of their own, no markers, a small difference, a tempo that changes', () => {
    expect(recordedTempo(made(120, [[100, 60], [90, 60], [120, 60]])).why).toBe('The recordings do not agree on one tempo: only 33% of the audio is at 100 bpm. The tempo is left as it is.');
    // A fifth of the audio is not warped at all: it would not follow a change of tempo
    expect(recordedTempo(made(84, [[120, 80], [null, 20]])).tempo).toBeNull();
    expect(recordedTempo(made(84, [[120, 91], [null, 9]])).tempo).toMatchObject({ bpm: 120 });
    expect(recordedTempo(made(84, [[null, 60]])).why).toBe('The clips of the project do not say what tempo they were recorded at: none of them has warp markers.');
    expect(recordedTempo(made(84, [[120, 6]])).tempo).toBeNull();
    expect(recordedTempo(made(120, [[122, 60]])).why).toBe('The project is at the tempo of its recordings (120 bpm; they say 122).');
    expect(recordedTempo(made(120, [[124, 60]])).tempo).toMatchObject({ bpm: 124 });
    expect(recordedTempo(made(84, [[120, 60]], { points: 2 })).why).toBe('The tempo of the project changes along the way: it is left as it is.');
    // What the app itself put on a Flair track says nothing of the recordings
    expect(recordedTempo(made(84, [[120, 60]], { name: 'Flair dry' })).tempo).toBeNull();
    expect(recordedTempo(made(84, [[120, 60]], { kind: 'bus' })).tempo).toBeNull();
  });
});

describe.skipIf(!engineProgram)('Prepare puts the project at the tempo of its recordings', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const session = (stage: Stage): Session => new Session({ engine: client, stage, runId: newRunId() });

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-tempo-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    // Three recordings of four seconds, in a project at 120
    song = await makeSong(client, scratch, 'Tempo');
  });

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('only Prepare has the tool, and it refuses where the tempo is not clearly another', async () => {
    expect(session('prepare').tools().map((tool) => tool.name)).toContain('set_tempo');
    for (const stage of ['arrange', 'mix', 'master'] as Stage[]) expect(session(stage).tools().map((tool) => tool.name)).not.toContain('set_tempo');
    const prepare = session('prepare');
    expect((await call(prepare, 'get_project')).text).not.toContain('TEMPO');
    const refused = await call(prepare, 'set_tempo', { reason: 'The song feels slow to me.' });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('none of them has warp markers. Nothing was changed.') });
    expect((await project()).tempoMap).toEqual([{ beat: 0, bpm: 120 }]);
  });

  test('recordings made at 90 in a project at 120: said first of all, set by the tool, and every clip plays as recorded on its bar', async () => {
    // Six beats to four seconds of each file: 90 beats a minute. At 120 they are over in three seconds.
    const before = await project();
    const clips = before.tracks.flatMap((track) => track.clips);
    expect(clips).toHaveLength(3);
    await client.command('batch.apply', { meta: user, commands: clips.map((clip) => ({ command: 'clip.setStretch', params: { clipId: clip.id, stretch: { markers: [{ beats: 0, seconds: 0 }, { beats: 6, seconds: 4 }] } } })) });
    expect(songSeconds(await project())).toBeCloseTo(3, 3);

    const prepare = session('prepare');
    const told = (await call(prepare, 'get_project')).text;
    expect(told.split('\n')[0]).toBe("TEMPO: The recordings were made at 90 bpm (their warp markers say so, for 100% of the audio), and the project is at 120: they play sped up to 1.33 times their speed, and the project's bars are not the music's bars. set_tempo puts the project at 90 bpm.");
    expect((await call(session('mix'), 'get_project')).text.split('\n')[0]).toMatch(/^TEMPO: .* The Prepare stage can put that right\.$/);

    const set = await call(prepare, 'set_tempo', { reason: 'The recordings were made at 90 and played too fast at 120.' });
    expect(set).toMatchObject({ isError: false });
    expect(set.text).toBe('The project is at 90 bpm now; it was at 120. Every clip is on the bar it was on, and the recordings play as they were made. The song is 0:04.0 long now. Say so in your summary: the person did not ask for it.');
    const after = await project();
    expect(after.tempoMap).toEqual([{ beat: 0, bpm: 90 }]);
    expect(after.timeSignature).toEqual(before.timeSignature);
    expect(after.tracks.flatMap((track) => track.clips.map((clip) => clip.startBeats))).toEqual(clips.map((clip) => clip.startBeats));
    expect(songSeconds(after)).toBeCloseTo(4, 3);
    // The change is the run's own, in the log with its reason: the user can take it back like any step
    const newest = (await client.command('history.list', { meta: user, limit: 1 })).entries[0]!;
    expect(newest).toMatchObject({ command: 'project.setTempo', reason: 'The recordings were made at 90 and played too fast at 120.' });
    // The model goes on editing without looking again: it has seen its own change
    expect((await call(prepare, 'edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'true_peak_db', of: 'mix', direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb: -14 } }] })).isError).toBe(false);

    // Once it is right there is nothing to set
    expect((await call(prepare, 'get_project')).text).not.toContain('TEMPO');
    expect(await call(prepare, 'set_tempo', { reason: 'Once more, to be sure of it.' })).toMatchObject({ isError: true, text: 'The project is at the tempo of its recordings (90 bpm; they say 90). Nothing was changed.' });
  }, 60000);

  test('not where the user has a track left as it is', async () => {
    await client.command('project.setTempo', { meta: user, bpm: 120 });
    await client.command('track.setLocked', { meta: user, trackId: song.voice, locked: true });
    const refused = await call(session('prepare'), 'set_tempo', { reason: 'The recordings were made at 90 and played too fast.' });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toBe('"Voice" is left as it is by the user, and a change of tempo changes how fast it plays. Nothing was changed: say in finish_stage that the tempo is off, and by how much.');
    expect((await project()).tempoMap).toEqual([{ beat: 0, bpm: 120 }]);
    await client.command('track.setLocked', { meta: user, trackId: song.voice, locked: false });

    // Nor where a moment stands in the song: what it put in was made for the tempo there is
    const flair = (await client.command('track.create', { meta: user, kind: 'audio', name: flairTracks.echo })).track.id;
    const copy = (await client.command('clip.add', { meta: user, trackId: flair, assetId: (await project()).assets[0]!.id, at: { beats: 8 } })).clip.id;
    const built = await call(session('prepare'), 'set_tempo', { reason: 'The recordings were made at 90 and played too fast.' });
    expect(built).toMatchObject({ isError: true, text: expect.stringContaining('The song has moments in it, and they were built for the tempo it has') });
    expect((await project()).tempoMap).toEqual([{ beat: 0, bpm: 120 }]);
    await client.command('clip.delete', { meta: user, clipId: copy });
    await client.command('track.setLocked', { meta: user, trackId: song.voice, locked: true });
  });
});
