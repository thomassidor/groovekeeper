// What the transport buttons mean: which stretch Loop sets, and where a level stands on the meter.
import { describe, expect, test } from 'vitest';
import type { Project, Transport } from '../../../packages/protocol/src/index.ts';
import { loopFor, meterValue } from '../src/window/transport.ts';

const song = (sections: Array<[startBar: number, lengthBars: number]> = [], signature: [number, number] = [4, 4]): Project =>
  ({
    tempoMap: [{ beat: 0, bpm: 120 }],
    timeSignature: { numerator: signature[0], denominator: signature[1] },
    sections: sections.map(([startBar, lengthBars], i) => ({ id: `sec_${i}`, name: `Part ${i}`, startBar, lengthBars, choices: [] })),
  }) as unknown as Project;

const standing = (lengthSeconds: number): Transport => ({ playing: false, seconds: 0, beats: 0, lengthSeconds, loop: null, listening: { solo: [], mute: [] }, comparing: null, warnings: [] });

describe('the stretch the Loop button sets', () => {
  test('the section playback stands in, from its first bar to the bar after its last', () => {
    // 120 bpm in 4/4: a bar is 2 seconds. Sections: bars 1 to 4, bars 5 to 12.
    const project = song([[1, 4], [5, 8]]);
    expect(loopFor(project, standing(60), 0)).toEqual({ from: { bar: 1 }, to: { bar: 5 } });
    expect(loopFor(project, standing(60), 7.9)).toEqual({ from: { bar: 1 }, to: { bar: 5 } });
    expect(loopFor(project, standing(60), 8)).toEqual({ from: { bar: 5 }, to: { bar: 13 } });
  });

  test('bars follow the time signature', () => {
    // 6/8 at 120 quarter notes a minute: a bar is three quarter notes, 1.5 seconds
    const project = song([[1, 2], [3, 2]], [6, 8]);
    expect(loopFor(project, standing(60), 2.9)).toEqual({ from: { bar: 1 }, to: { bar: 3 } });
    expect(loopFor(project, standing(60), 3)).toEqual({ from: { bar: 3 }, to: { bar: 5 } });
  });

  test('outside every section, or without sections: the whole song', () => {
    expect(loopFor(song(), standing(20), 3)).toEqual({ from: { seconds: 0 }, to: { seconds: 20 } });
    expect(loopFor(song([[1, 2]]), standing(20), 10)).toEqual({ from: { seconds: 0 }, to: { seconds: 20 } });
  });

  test('a song with nothing in it has nothing to loop', () => {
    expect(loopFor(song(), standing(0), 0)).toBeNull();
  });
});

describe('a level on the meter', () => {
  test('60 dB from end to end, and never off it', () => {
    expect(meterValue(0)).toBe(1);
    expect(meterValue(-30)).toBe(0.5);
    expect(meterValue(-60)).toBe(0);
    expect(meterValue(-100)).toBe(0);
    expect(meterValue(3)).toBe(1);
    // The meter turns amber above 0.8: that is 12 dB under full scale
    expect(meterValue(-12)).toBeCloseTo(0.8, 10);
  });
});
