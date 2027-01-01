// The energy line: from the loudness the engine measured of each bar to places in the band under the sections
// (src/window/timeline/energy.ts).
import { describe, expect, test } from 'vitest';
import type { Analysis } from '../../../packages/protocol/src/generated.ts';
import { energyOf, sectionLoudness } from '../src/window/timeline/energy.ts';

const mix = (lufs: Array<number | null>, first = 1, sections: Array<{ sectionId: string; integratedLufs: number | null }> = []): Analysis => ({ bars: { first, lufs }, sections }) as unknown as Analysis;

describe('the energy line', () => {
  test('nothing measured, or a measurement without bars: no line', () => {
    expect(energyOf(null, null, false)).toBeNull();
    expect(energyOf({ sections: [] } as unknown as Analysis, null, false)).toBeNull();
  });

  test('the loudest bar is at the top, the quietest at the foot, and a bar with nothing in it breaks the line', () => {
    const line = energyOf(mix([-30, -18, null, -12, -24]), null, false)!;
    expect(line.bars.map((bar) => (bar === null ? null : Math.round(bar * 1000) / 1000))).toEqual([0, 0.667, null, 1, 0.333]);
    expect(line.before).toBeNull();
    expect(line.changing).toBe(false);
  });

  test('a song that is flat is drawn flat: the band never spans less than 9 LU', () => {
    const line = energyOf(mix([-14, -15, -14.5]), null, false)!;
    expect(line.bars[0]).toBe(1);
    expect(line.bars[1]).toBeCloseTo(1 - 1 / 9, 6);
    expect(line.bars[2]).toBeCloseTo(1 - 0.5 / 9, 6);
  });

  test('a very quiet bar does not press the rest against the top: never more than 24 LU, and what is below is at the foot', () => {
    const line = energyOf(mix([-60, -20, -10]), null, false)!;
    expect(line.bars[0]).toBe(0);
    expect(line.bars[1]).toBeCloseTo(1 - 10 / 24, 6);
    expect(line.bars[2]).toBe(1);
  });

  test('silence all through: a band with no line in it', () => {
    expect(energyOf(mix([null, null]), null, true)).toEqual({ bars: [null, null], before: null, changing: true });
  });

  test('a measurement that begins later in the song leaves the bars before it empty', () => {
    expect(energyOf(mix([-20, -11], 3), null, false)!.bars).toEqual([null, null, 0, 1]);
  });

  test('as it was and as it is share one scale, and the AI at work is said', () => {
    // Before: flat. Now: the second bar lifted by 6 dB, and a third bar added.
    const line = energyOf(mix([-18, -12, -15]), mix([-18, -18]), true)!;
    expect(line.changing).toBe(true);
    expect(line.bars[0]).toBeCloseTo(1 - 6 / 9, 6);
    expect(line.bars[1]).toBe(1);
    expect(line.before).toHaveLength(2);
    expect(line.before![0]).toBeCloseTo(1 - 6 / 9, 6);
    expect(line.before![1]).toBeCloseTo(1 - 6 / 9, 6);
  });

  test('before and now the same: one line, not two on top of each other', () => {
    expect(energyOf(mix([-18, -12]), mix([-18, -12]), false)!.before).toBeNull();
  });

  test('how loud a section is, in words', () => {
    const now = mix([], 1, [
      { sectionId: 'sec_1', integratedLufs: -17.44 },
      { sectionId: 'sec_2', integratedLufs: null },
    ]);
    expect(sectionLoudness(now, 'sec_1')).toBe('\u221217.4 LUFS');
    expect(sectionLoudness(now, 'sec_2')).toBeNull();
    expect(sectionLoudness(now, 'sec_9')).toBeNull();
    expect(sectionLoudness(null, 'sec_1')).toBeNull();
  });
});
