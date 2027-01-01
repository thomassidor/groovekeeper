// What a track is set to at a place in the song: the plain value, or the curve's where there is one.
import { describe, expect, test } from 'vitest';
import { setAt, valueAt } from '../src/window/timeline/level.ts';

describe('what a track is set to at a place in the song', () => {
  test('a curve: straight lines between its points, flat before the first and after the last, and a jump where two share a beat', () => {
    const points = [
      { beat: 8, value: -12 },
      { beat: 16, value: -6 },
      { beat: 16, value: 0 },
      { beat: 24, value: -3 },
    ];
    expect(valueAt(points, 0)).toBe(-12);
    expect(valueAt(points, 8)).toBe(-12);
    expect(valueAt(points, 12)).toBe(-9);
    expect(valueAt(points, 15.999)).toBeCloseTo(-6, 2);
    expect(valueAt(points, 16)).toBe(0);
    expect(valueAt(points, 20)).toBe(-1.5);
    expect(valueAt(points, 100)).toBe(-3);
    expect(valueAt([{ beat: 4, value: -2 }], 9)).toBe(-2);
    expect(valueAt([], 9)).toBe(0);
  });

  test('a track: its plain level and pan, and the curve in place of either where one is drawn', () => {
    const plain = { volumeDb: -7.5, pan: 0.25, automation: [] };
    expect(setAt(plain, 'volume', 40)).toBe(-7.5);
    expect(setAt(plain, 'pan', 40)).toBe(0.25);
    const ridden = {
      volumeDb: -7.5,
      pan: 0.25,
      automation: [
        { target: { kind: 'volume' as const }, points: [{ beat: 0, value: -10 }, { beat: 8, value: -2 }] },
        // A lane with no points is no curve
        { target: { kind: 'pan' as const }, points: [] },
      ],
    };
    expect(setAt(ridden, 'volume', 4)).toBe(-6);
    expect(setAt(ridden, 'pan', 4)).toBe(0.25);
  });
});
