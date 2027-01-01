// The frames the engine sends without being asked while something plays, read from their bytes.
import { describe, expect, test } from 'vitest';
import { readLevelsFrame, readMeterFrame } from '../src/client.ts';

function levelsFrame(peaks: number[], bands: number[][], name = 'GKL1'): ArrayBuffer {
  const each = bands[0]?.length ?? 0;
  const frame = new ArrayBuffer(12 + 4 * (peaks.length + peaks.length * each));
  const view = new DataView(frame);
  [...name].forEach((letter, i) => view.setUint8(i, letter.charCodeAt(0)));
  view.setUint32(4, peaks.length, true);
  view.setUint32(8, each, true);
  peaks.forEach((db, i) => view.setFloat32(12 + 4 * i, db, true));
  bands.flat().forEach((db, i) => view.setFloat32(12 + 4 * (peaks.length + i), db, true));
  return frame;
}

describe('the frames of a playing song', () => {
  test('the levels of the tracks: a peak for each, and each one\'s bands', () => {
    expect(readLevelsFrame(levelsFrame([-6, -100], [[-20, -30, -40], [-120, -120, -120]]))).toEqual({ peakDb: [-6, -100], bandsDb: [[-20, -30, -40], [-120, -120, -120]] });
    // Without bands, and with no tracks at all
    expect(readLevelsFrame(levelsFrame([-6, -12.5], []))).toEqual({ peakDb: [-6, -12.5], bandsDb: [[], []] });
    expect(readLevelsFrame(levelsFrame([], []))).toEqual({ peakDb: [], bandsDb: [] });
  });

  test('a frame that is something else, or not whole, is no levels', () => {
    expect(readLevelsFrame(levelsFrame([-6], [[-20]], 'GKL2'))).toBeNull();
    expect(readLevelsFrame(levelsFrame([-6], [[-20]]).slice(0, 16))).toBeNull();
    expect(readLevelsFrame(new ArrayBuffer(4))).toBeNull();
    // A meter is not levels, and levels are not a meter
    const meter = new ArrayBuffer(20);
    const view = new DataView(meter);
    [...'GKM1'].forEach((letter, i) => view.setUint8(i, letter.charCodeAt(0)));
    view.setFloat64(4, 1.5, true);
    view.setFloat32(12, -6, true);
    view.setFloat32(16, -12.5, true);
    expect(readMeterFrame(meter)).toEqual({ seconds: 1.5, peakDb: [-6, -12.5] });
    expect(readLevelsFrame(meter)).toBeNull();
    expect(readMeterFrame(levelsFrame([-6, -6], []))).toBeNull();
  });
});
