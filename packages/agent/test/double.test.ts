// Doubling: a second recording of a part beside the one that plays, each to its side, and only where the two are
// played tightly. Against the real engine, with plucked tones that are made up here.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { listFiles, propose, runFileImport } from '../../file-import/src/index.ts';
import { EngineClient, startEngine, type Project, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { newRunId, Session } from '../src/index.ts';
import { doubleWidth, flairTracks, panSteps, tightness, type Moment } from '../src/moments.ts';
import { call, user, writeSound } from './song.ts';

describe.skipIf(!engineProgram)('doubling a part with its second recording', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let sections: string[];
  let guitar: string;
  let takes: Record<string, string>;

  const project = async (): Promise<Project> => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
  const panLine = (now: Project): number[][] => (now.tracks.find((track) => track.id === guitar)!.automation.find((lane) => lane.target.kind === 'pan')?.points ?? []).map((point) => [point.beat, point.value]);
  const beside = (now: Project): number[][] => (now.tracks.find((track) => track.name === flairTracks.right)?.clips ?? []).map((clip) => [clip.startBeats, clip.offsetSeconds, clip.lengthSeconds]);

  // Twelve seconds, which are six bars at 120: a note plucked every half second, or one held note
  const plucked = (hz: number, late: number) => (t: number): number => {
    const since = (((t - late) % 0.5) + 0.5) % 0.5;
    return t < late ? 0 : 0.3 * Math.exp(-8 * since) * Math.sin(2 * Math.PI * hz * since);
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-double-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    mkdirSync(join(scratch, 'recordings', 'Guitar'), { recursive: true });
    mkdirSync(join(scratch, 'recordings', 'Bass'), { recursive: true });
    writeSound(join(scratch, 'recordings', 'Guitar', 'take 1.wav'), 12, plucked(220, 0));
    // Played again: a few milliseconds off, and not the same sound
    writeSound(join(scratch, 'recordings', 'Guitar', 'take 2.wav'), 12, plucked(223, 0.004));
    // Played loosely: every note 80 ms late
    writeSound(join(scratch, 'recordings', 'Guitar', 'take 3.wav'), 12, plucked(220, 0.08));
    // One held note: nothing starts in it
    writeSound(join(scratch, 'recordings', 'Guitar', 'take 4.wav'), 12, (t) => 0.2 * Math.sin(2 * Math.PI * 220 * t));
    writeSound(join(scratch, 'recordings', 'Bass', 'take 1.wav'), 12, (t) => 0.1 * Math.sin(2 * Math.PI * 63 * t));
    await runFileImport(client, propose(listFiles(join(scratch, 'recordings'))), { root: join(scratch, 'recordings'), projectFolder: join(scratch, 'Song'), name: 'Song', bpm: 120 });
    sections = [];
    for (const [name, startBar] of [['Verse', 1], ['Chorus', 3], ['Outro', 5]] as const) sections.push((await client.command('section.create', { meta: user, name, startBar, lengthBars: 2 })).section.id);
    const now = await project();
    guitar = now.tracks.find((track) => track.name === 'Guitar')!.id;
    takes = Object.fromEntries(now.parts.find((part) => part.name === 'Guitar')!.variants.map((variant) => [variant.name, variant.id]));
  }, 60000);

  afterAll(async () => {
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('two outlines that rise at the same places are tight, moved against each other they are late, and one without a rise is not told', () => {
    const outline = (at: number[]): { perSecond: number; peaks: Uint8Array } => ({ perSecond: 50, peaks: Uint8Array.from({ length: 200 }, (_, i) => (at.some((one) => i >= one && i < one + 5) ? 200 - 20 * (i - at.find((one) => i >= one && i < one + 5)!) : 60)) });
    const pairs = [{ a: { assetId: 'a', fromSeconds: 0.2 }, b: { assetId: 'b', fromSeconds: 0.2 }, seconds: 3.6 }];
    const a = outline([25, 50, 75, 100, 125, 150]);
    expect(tightness(pairs, new Map([['a', a], ['b', outline([25, 50, 75, 100, 125, 150])]]))).toEqual({ alike: 1, lateMs: 0 });
    expect(tightness(pairs, new Map([['a', a], ['b', outline([28, 53, 78, 103, 128, 153])]]))).toEqual({ alike: 1, lateMs: 60 });
    expect(tightness(pairs, new Map([['a', a], ['b', outline([23, 48, 73, 98, 123, 148])]]))).toEqual({ alike: 1, lateMs: -40 });
    expect(tightness(pairs, new Map([['a', a], ['b', outline([])]]))).toBeNull();
    // Another rhythm: some of its notes fall on the others', most do not
    expect(tightness(pairs, new Map([['a', a], ['b', outline([25, 44, 63, 82, 101, 120, 139, 158])]]))!.alike).toBeLessThan(0.5);
  });

  test('a tight second recording is laid beside the part, each to its side, for the section only; a loose one and a held note are refused', async () => {
    const before = await project();
    const told: Moment[][] = [];
    const session = new Session({ engine: client, stage: 'arrange', runId: newRunId(), flair: 'little', onMoments: (all) => told.push(all) });

    const loose = await call(session, 'add_moment', { section_id: sections[1], move: 'double', track_id: guitar, variant_id: takes['take 3'], why: 'A wide chorus.' });
    expect(loose.isError).toBe(true);
    expect(loose.text).toMatch(/^"take 3" is not played tightly enough against what "Guitar" plays in "Chorus": \d\.\d\d alike in where their sounds start \(1 is the same\), "take 3" (7|8|9)\d ms late\. A double needs at least 0\.5 and at most 30 ms\. Pick another variant or another move\. Nothing was changed\.$/);
    const held = await call(session, 'add_moment', { section_id: sections[1], move: 'double', track_id: guitar, variant_id: takes['take 4'], why: 'A wide chorus.' });
    expect(held.text).toContain('has no sounds that start there');
    const same = await call(session, 'add_moment', { section_id: sections[1], move: 'double', track_id: guitar, variant_id: takes['take 1'], why: 'A wide chorus.' });
    expect(same.text).toContain('"take 1" is what "Guitar" plays in "Chorus" already.');
    expect((await project()).revision).toBe(before.revision);

    const added = await call(session, 'add_moment', { section_id: sections[1], move: 'double', track_id: guitar, variant_id: takes['take 2'], why: 'A wide chorus.' });
    expect(added.isError).toBe(false);
    expect(added.text).toContain('Double: through "Chorus" "take 2" of Guitar plays beside "Guitar", the one to the right and the other to the left.');
    let now = await project();
    // The second recording plays the chorus and no more: bars 3 and 4, from the fourth second of its file
    expect(beside(now)).toEqual([[8, 4, 4]]);
    const right = now.tracks.find((track) => track.name === flairTracks.right)!;
    expect(right.pan).toBe(doubleWidth);
    expect(right.clips[0]!.assetId).toBe(now.parts.find((part) => part.name === 'Guitar')!.variants.find((variant) => variant.name === 'take 2')!.assetId);
    // The guitar itself goes to the left for the chorus, and is back where it sits as the chorus ends
    expect(panLine(now)).toEqual([[7.875, 0], [8, -doubleWidth], [15.875, -doubleWidth], [16, 0]]);
    expect(now.tracks.find((track) => track.id === guitar)!.clips).toEqual(before.tracks.find((track) => track.id === guitar)!.clips);
    expect(told.at(-1)![0]!.pan).toEqual({ trackId: guitar, fromBeat: 8, toBeat: 16, value: -doubleWidth });

    // The outro too: the two stretches share the track's one pan line
    const second = await call(session, 'add_moment', { section_id: sections[2], move: 'double', track_id: guitar, variant_id: takes['take 2'], why: 'It stays wide to the end.' });
    expect(second.isError).toBe(false);
    now = await project();
    expect(beside(now)).toEqual([[8, 4, 4], [16, 8, 4]]);
    expect(panLine(now)).toEqual([[7.875, 0], [8, -doubleWidth], [15.875, -doubleWidth], [16, -doubleWidth], [23.875, -doubleWidth], [24, 0]]);

    // The first one out: the chorus is as it was, and the outro stays doubled
    const [first, last] = told.at(-1)!;
    expect((await call(session, 'remove_moment', { moment_id: first!.id })).isError).toBe(false);
    now = await project();
    expect(beside(now)).toEqual([[16, 8, 4]]);
    expect(panLine(now)).toEqual([[7.875, 0], [8, 0], [15.875, 0], [16, -doubleWidth], [23.875, -doubleWidth], [24, 0]]);
    // The last one out: the pan line is gone, and the plain pan can be set again
    expect(panSteps(now, last!.pan!, 'out')).toEqual([{ command: 'automation.clear', params: { trackId: guitar, target: { kind: 'pan' } } }]);
    expect((await call(session, 'remove_moment', { moment_id: last!.id })).isError).toBe(false);
    now = await project();
    expect(beside(now)).toEqual([]);
    expect(panLine(now)).toEqual([]);
    await client.command('track.setPan', { meta: user, trackId: guitar, pan: 0.2 });
    await client.command('track.setPan', { meta: user, trackId: guitar, pan: 0 });
  }, 120000);
});
