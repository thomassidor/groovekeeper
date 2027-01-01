// What the window has measured next, and how a measurement becomes the levels of a graph (src/window/measured.ts).
import { describe, expect, test } from 'vitest';
import type { Analysis, Project } from '../../../packages/protocol/src/generated.ts';
import type { AgentView } from '../src/agent-view.ts';
import { fullestBand, graphLevels, nothingMeasured, stageAtWork, wantKey, wanted, withMeasured, type Measured } from '../src/window/measured.ts';

// Only what `wanted` reads of a project
function project(revision: number, tracks: Array<{ id: string; kind: string; clips: number }>): Project {
  return { id: 'prj_1', revision, tracks: tracks.map((track) => ({ id: track.id, kind: track.kind, clips: Array.from({ length: track.clips }, () => ({})) })) } as unknown as Project;
}

const song = (revision: number): Project =>
  project(revision, [
    { id: 'trk_voice', kind: 'audio', clips: 1 },
    { id: 'trk_bus', kind: 'bus', clips: 0 },
    { id: 'trk_master', kind: 'master', clips: 0 },
  ]);

const bandsHz = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
const analysis = (spectrum: number[] = bandsHz.map(() => -40)): Analysis => ({ spectrum, bandsHz }) as unknown as Analysis;
const none = new Map<string, number>();

// Only what `stageAtWork` reads of the AI's state
const stages = (...all: Array<[status: string, from: string | null]>): AgentView => ({ stages: all.map(([status, fromCheckpointId]) => ({ status, fromCheckpointId })) }) as unknown as AgentView;

describe('the stage the AI is at, and the mix as it was where that stage began', () => {
  test('the stage it works on, or whose work waits for the user; none before the first and after the last', () => {
    expect(stageAtWork(null)).toBeNull();
    expect(stageAtWork(stages(['todo', null], ['todo', null]))).toBeNull();
    expect(stageAtWork(stages(['done', 'chk_1'], ['skipped', null], ['done', 'chk_2']))).toBeNull();
    expect(stageAtWork(stages(['done', 'chk_1'], ['running', 'chk_2'], ['todo', null]))?.fromCheckpointId).toBe('chk_2');
    for (const status of ['waiting', 'question', 'paused']) expect(stageAtWork(stages(['done', 'chk_1'], [status, 'chk_2']))?.fromCheckpointId).toBe('chk_2');
  });

  test('it is measured once, after the mix and before the picked track, and again for another stage', () => {
    let measured = withMeasured(nothingMeasured, { what: 'mix' }, 7, analysis());
    expect(wanted(song(7), 'trk_voice', measured, none, 'chk_2')).toEqual({ what: 'mixAt', checkpointId: 'chk_2' });
    expect(wantKey({ what: 'mixAt', checkpointId: 'chk_2' })).toBe('mixAt:chk_2');
    // Not before the mix itself
    expect(wanted(song(8), 'trk_voice', measured, none, 'chk_2')).toEqual({ what: 'mix' });

    const was = analysis(bandsHz.map(() => -30));
    measured = withMeasured(measured, { what: 'mixAt', checkpointId: 'chk_2' }, 7, was);
    expect(measured.mixAt).toEqual({ checkpointId: 'chk_2', analysis: was });
    expect(wanted(song(7), 'trk_voice', measured, none, 'chk_2')).toEqual({ what: 'track', trackId: 'trk_voice', where: 'output' });
    // The project changes, the checkpoint does not: it is not measured again
    measured = withMeasured(measured, { what: 'mix' }, 8, analysis());
    expect(wanted(song(8), null, measured, none, 'chk_2')).toBeNull();
    // The next stage begins somewhere else
    expect(wanted(song(8), null, measured, none, 'chk_3')).toEqual({ what: 'mixAt', checkpointId: 'chk_3' });
    // The AI at no stage: nothing of the kind
    expect(wanted(song(8), null, measured, none, null)).toBeNull();
    // Refused (the checkpoint had no clips): not asked again while the project stands
    expect(wanted(song(8), null, measured, new Map([['mixAt:chk_3', 8]]), 'chk_3')).toBeNull();
  });
});

describe('what the window has measured next', () => {
  test('nothing without a project, or with one that has no clips', () => {
    expect(wanted(null, null, nothingMeasured, none)).toBeNull();
    expect(wanted(project(3, [{ id: 'trk_master', kind: 'master', clips: 0 }]), 'trk_master', nothingMeasured, none)).toBeNull();
  });

  test('the mix first, then the picked track after its devices, then before them, then nothing', () => {
    let measured: Measured = nothingMeasured;
    const steps: string[] = [];
    for (let i = 0; i < 5; i++) {
      const want = wanted(song(7), 'trk_voice', measured, none);
      if (!want) break;
      steps.push(wantKey(want));
      measured = withMeasured(measured, want, 7, analysis());
    }
    expect(steps).toEqual(['mix', 'output:trk_voice', 'source:trk_voice']);
    expect(measured.mix?.revision).toBe(7);
    expect(measured.track).toMatchObject({ trackId: 'trk_voice', revision: 7, beforeRevision: 7 });
  });

  test('no track picked, or the master: the mix is all', () => {
    const measured = withMeasured(nothingMeasured, { what: 'mix' }, 7, analysis());
    expect(wanted(song(7), null, measured, none)).toBeNull();
    expect(wanted(song(7), 'trk_master', measured, none)).toBeNull();
    expect(wanted(song(7), 'trk_gone', measured, none)).toBeNull();
  });

  test('after a change everything is measured again, and what was there stays until then', () => {
    let measured = withMeasured(nothingMeasured, { what: 'mix' }, 7, analysis());
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'output' }, 7, analysis());
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'source' }, 7, analysis([...bandsHz.map(() => -50)]));
    expect(wanted(song(8), 'trk_voice', measured, none)).toEqual({ what: 'mix' });

    measured = withMeasured(measured, { what: 'mix' }, 8, analysis());
    expect(wanted(song(8), 'trk_voice', measured, none)).toEqual({ what: 'track', trackId: 'trk_voice', where: 'output' });
    // The new "after" comes with the old "before" still beside it
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'output' }, 8, analysis());
    expect(measured.track).toMatchObject({ revision: 8, beforeRevision: 7 });
    expect(measured.track!.before!.spectrum[0]).toBe(-50);
    expect(wanted(song(8), 'trk_voice', measured, none)).toEqual({ what: 'track', trackId: 'trk_voice', where: 'source' });
  });

  test('another track: what was measured of the first is not shown as its own', () => {
    let measured = withMeasured(nothingMeasured, { what: 'mix' }, 7, analysis());
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'output' }, 7, analysis());
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'source' }, 7, analysis());
    expect(wanted(song(7), 'trk_bus', measured, none)).toEqual({ what: 'track', trackId: 'trk_bus', where: 'output' });
    measured = withMeasured(measured, { what: 'track', trackId: 'trk_bus', where: 'output' }, 7, analysis());
    expect(measured.track).toMatchObject({ trackId: 'trk_bus', before: null, beforeRevision: null });
    // A "before" that arrives for a track that is no longer the one shown is dropped
    expect(withMeasured(measured, { what: 'track', trackId: 'trk_voice', where: 'source' }, 7, analysis())).toBe(measured);
  });

  test('what the engine would not measure is not asked again until the project has changed', () => {
    const measured = withMeasured(nothingMeasured, { what: 'mix' }, 7, analysis());
    const givenUp = new Map([['output:trk_bus', 7]]);
    expect(wanted(song(7), 'trk_bus', measured, givenUp)).toBeNull();
    expect(wanted(song(7), 'trk_bus', nothingMeasured, new Map([['mix', 7]]))).toEqual({ what: 'track', trackId: 'trk_bus', where: 'output' });
    const next = withMeasured(nothingMeasured, { what: 'mix' }, 8, analysis());
    expect(wanted(song(8), 'trk_bus', next, givenUp)).toEqual({ what: 'track', trackId: 'trk_bus', where: 'output' });
  });
});

describe('the levels a spectrum graph draws', () => {
  test('31 bands from 30, with the fullest 3 dB under the top of the graph', () => {
    const spectrum = bandsHz.map((hz) => (hz === 1000 ? -30 : -52));
    const levels = graphLevels(spectrum);
    expect(levels).toHaveLength(31);
    // The graph's bands start at 20 Hz: 1 kHz is its 18th
    expect(levels[17]).toBe(-17);
    expect(levels[0]).toBe(levels[1]);
    expect(levels[30]).toBe(-39);
  });

  test('a second line is moved by as much as the first, so the two can be held against each other', () => {
    const after = bandsHz.map(() => -30);
    const before = bandsHz.map(() => -36);
    expect(graphLevels(before, after)[10]).toBe(-23);
    expect(graphLevels(after)[10]).toBe(-17);
  });

  test('the fullest band, or none in silence', () => {
    expect(fullestBand(analysis(bandsHz.map((hz) => (hz === 250 ? -20 : -45))))).toBe(250);
    expect(fullestBand(analysis(bandsHz.map(() => -120)))).toBeNull();
  });
});
