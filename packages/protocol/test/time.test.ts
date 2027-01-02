// Where a clip's audio falls on the timeline, in numbers worked out by hand.
import { expect, test } from 'vitest';
import type { Clip } from '../src/generated.ts';
import { clipSpan, Tempo } from '../src/time.ts';

const clip = (more: Partial<Clip>): Clip => ({ id: 'clp_000000000001', assetId: 'ast_000000000001', startBeats: 0, offsetSeconds: 0, lengthSeconds: 2, gainDb: 0, fadeInSeconds: 0, fadeOutSeconds: 0, ...more }) as Clip;

test('a reversed clip with uneven markers is turned round in time, as the engine plays it', () => {
  // 60 beats a minute: a beat is a second. The file's first second is a beat, its second one three beats.
  const tempo = new Tempo([{ beat: 0, bpm: 60 }]);
  const markers = [
    { seconds: 0, beats: 0 },
    { seconds: 1, beats: 1 },
    { seconds: 2, beats: 4 },
  ];
  const forward = clipSpan(clip({ stretch: { markers } }), tempo);
  expect([forward.fromBeat, forward.toBeat]).toEqual([0, 4]);
  expect(forward.sourceAt(1)).toBeCloseTo(1, 9);
  expect(forward.sourceAt(2.5)).toBeCloseTo(1.5, 9);

  const back = clipSpan(clip({ stretch: { markers }, reversed: true }), tempo);
  expect([back.fromBeat, back.toBeat]).toEqual([0, 4]);
  expect(back.sourceAt(0)).toBeCloseTo(2, 9);
  expect(back.sourceAt(4)).toBeCloseTo(0, 9);
  // Three beats in, a beat is left: it is where the clip the right way round is after one beat, at the file's first second
  expect(back.sourceAt(3)).toBeCloseTo(1, 9);
  // Half a beat in: where the other is half a beat before its end
  expect(back.sourceAt(0.5)).toBeCloseTo(1 + 2.5 / 3, 9);
});

test('a reversed clip across a change of tempo is turned round in time too', () => {
  // Two beats at 60, then 120: a clip of three seconds from beat 0 ends at beat 4
  const tempo = new Tempo([
    { beat: 0, bpm: 60 },
    { beat: 2, bpm: 120 },
  ]);
  const back = clipSpan(clip({ lengthSeconds: 3, reversed: true }), tempo);
  expect(back.toBeat).toBeCloseTo(4, 9);
  // A second in (beat 1), two seconds are left: the file's second second
  expect(back.sourceAt(1)).toBeCloseTo(2, 9);
  // Beat 3 is two and a half seconds in: half a second is left
  expect(back.sourceAt(3)).toBeCloseTo(0.5, 9);
});
