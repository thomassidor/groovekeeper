// How the window writes numbers and places (docs/design.md, section 9).
import { describe, expect, test } from 'vitest';
import { againstTarget, barBeat, beatsAt, count, duration, level, number, tempo, time, widthValue, widthWords } from '../src/window/words.ts';

describe('the window\'s numbers and places', () => {
  test('a number has one decimal and a real minus sign', () => {
    expect(number(-6.52)).toBe('\u22126.5');
    expect(number(3)).toBe('3.0');
    expect(number(-0.04)).toBe('0.0'); // no minus for nothing
    expect(number(-17.44, 2)).toBe('\u221217.44');
  });

  test('a tempo is whole where it is whole', () => {
    expect(tempo(120)).toBe('120 bpm');
    expect(tempo(92.5)).toBe('92.5 bpm');
  });

  test('a level has its unit, and silence is not a number', () => {
    expect(level(-6.52)).toBe('\u22126.5 dB');
    expect(level(0)).toBe('0.0 dB');
    expect(level(1.2)).toBe('1.2 dB');
    expect(level(-100)).toBe('\u2212\u221e dB');
  });

  test('a length is minutes and whole seconds', () => {
    expect(duration(212.4)).toBe('3:32');
    expect(duration(20)).toBe('0:20');
    expect(duration(0)).toBe('0:00');
    expect(duration(59.999999)).toBe('1:00'); // a length worked out from samples can be a hair short
    expect(duration(-3)).toBe('0:00');
  });

  test('time is minutes, seconds and tenths, and never ahead of itself', () => {
    expect(time(0)).toBe('0:00.0');
    expect(time(60.74)).toBe('1:00.7');
    expect(time(59.99)).toBe('0:59.9');
    expect(time(725.3)).toBe('12:05.3');
    expect(time(0.3)).toBe('0:00.3'); // 0.3 is a little less than three tenths as a float
    expect(time(-1)).toBe('0:00.0');
  });

  test('beats follow the tempo, also where it changes', () => {
    expect(beatsAt([{ beat: 0, bpm: 120 }], 2)).toBe(4);
    expect(beatsAt([{ beat: 0, bpm: 60 }], 2.5)).toBe(2.5);
    // 8 beats at 120 take 4 seconds; from there on 60
    const map = [{ beat: 0, bpm: 120 }, { beat: 8, bpm: 60 }];
    expect(beatsAt(map, 3)).toBe(6);
    expect(beatsAt(map, 4)).toBe(8);
    expect(beatsAt(map, 6)).toBe(10);
    expect(beatsAt([], 1)).toBe(2); // nothing said: 120
  });

  test('a place is bar.beat, both from 1, in the song\'s own time', () => {
    const four = { numerator: 4, denominator: 4 } as const;
    expect(barBeat(0, four)).toBe('1.1');
    expect(barBeat(5, four)).toBe('2.2');
    expect(barBeat(105, four)).toBe('27.2');
    expect(barBeat(3.99, four)).toBe('1.4');
    expect(barBeat(3.9999999999, four)).toBe('2.1'); // a hair before the beat is the beat
    expect(barBeat(7.9999999999, four)).toBe('3.1');
    // 6/8: a bar is six eighths, which is three quarter notes
    expect(barBeat(3, { numerator: 6, denominator: 8 })).toBe('2.1');
    expect(barBeat(1, { numerator: 6, denominator: 8 })).toBe('1.3');
    expect(barBeat(6, { numerator: 3, denominator: 4 })).toBe('3.1');
  });

  test('one of a thing, or several', () => {
    expect(count(1, 'clip')).toBe('1 clip');
    expect(count(0, 'clip')).toBe('0 clips');
    expect(count(3, 'device')).toBe('3 devices');
  });

  test('how far a loudness is from the one aimed for', () => {
    expect(againstTarget(-16.1, -14)).toBe('2.1 LU under');
    expect(againstTarget(-9.2, -14)).toBe('4.8 LU over');
    expect(againstTarget(-14.4, -14)).toBe('on target');
    expect(againstTarget(-13.6, -14)).toBe('on target');
    expect(againstTarget(-14.5, -14)).toBe('0.5 LU under');
  });

  test('how wide a mix is, by how alike its two sides are: in a word, and on a meter', () => {
    expect([1, 0.96, 0.95, 0.71, 0.7, 0.31, 0.3, 0, -0.01, -1].map(widthWords)).toEqual(['mono', 'mono', 'narrow', 'narrow', 'wide', 'wide', 'very wide', 'very wide', 'out of phase', 'out of phase']);
    expect(widthWords(null)).toBe('one side only');
    expect([1, 0.75, 0, -0.5, null].map(widthValue)).toEqual([0, 0.25, 1, 1, 0]);
  });
});
