// Says how far two renders of the same song are apart in time, around given places. For M3's check: a Set that was
// imported lines up with Live's own export within 10 ms at every clip start.
//
// The two files are never alike sample for sample: Live and this engine stretch by different methods, and a mix has
// other tracks playing at a clip's start. So the loudness over time is compared, not the samples: where the sound
// swells and falls around a place in one file is looked for in the other.
import type { AudioSamples } from './audio-file.ts';

/** How loud the file is in each thousandth of a second: the root of the mean square. */
export function loudness(audio: AudioSamples): Float32Array {
  const length = Math.ceil((audio.frames * 1000) / audio.sampleRate);
  const sums = new Float64Array(length);
  const counts = new Uint32Array(length);
  for (let frame = 0; frame < audio.frames; frame++) {
    const at = Math.floor((frame * 1000) / audio.sampleRate);
    sums[at]! += audio.mono[frame]! * audio.mono[frame]!;
    counts[at]!++;
  }
  const result = new Float32Array(length);
  for (let i = 0; i < length; i++) result[i] = counts[i] ? Math.sqrt(sums[i]! / counts[i]!) : 0;
  return result;
}

export interface LagOptions {
  /** What is looked at: from so long before the place to so long after it, in milliseconds. */
  beforeMs?: number;
  afterMs?: number;
  /** How far apart the two may be and still be found, in milliseconds. */
  searchMs?: number;
}

export type Lag =
  /** `ms` is how much later the sound comes in the second file. `alike` is how well the two fit there, from 0 to 1. */
  | { found: true; ms: number; alike: number }
  /** silent: nothing to hear there in the first file. steady: the loudness does not change there. unlike: no place in the second file fits. */
  | { found: false; why: 'silent' | 'steady' | 'unlike' };

/** Quieter than this is silence: -80 dBFS. */
const SILENCE = 1e-4;
/** Two stretches of loudness that fit less well than this are not taken to be the same sound. */
const ALIKE_ENOUGH = 0.6;

/** Where the sound around `seconds` of the first file is in the second. Both are given as loudness, from loudness(). */
export function lagAt(first: Float32Array, second: Float32Array, seconds: number, options: LagOptions = {}): Lag {
  const before = options.beforeMs ?? 50;
  const after = options.afterMs ?? 300;
  const search = options.searchMs ?? 100;
  const from = Math.round(seconds * 1000) - before;
  const length = before + after;
  const at = (list: Float32Array, i: number): number => (i >= 0 && i < list.length ? list[i]! : 0);

  let mean = 0;
  let peak = 0;
  for (let i = 0; i < length; i++) {
    const value = at(first, from + i);
    mean += value / length;
    peak = Math.max(peak, value);
  }
  if (peak < SILENCE) return { found: false, why: 'silent' };
  let spread = 0;
  for (let i = 0; i < length; i++) spread += (at(first, from + i) - mean) ** 2;
  if (Math.sqrt(spread / length) < 0.05 * mean) return { found: false, why: 'steady' };

  const fit = (lag: number): number => {
    let other = 0;
    for (let i = 0; i < length; i++) other += at(second, from + lag + i) / length;
    let both = 0;
    let otherSpread = 0;
    for (let i = 0; i < length; i++) {
      const b = at(second, from + lag + i) - other;
      both += (at(first, from + i) - mean) * b;
      otherSpread += b * b;
    }
    return otherSpread > 0 ? both / Math.sqrt(spread * otherSpread) : 0;
  };
  let best = 0;
  let bestFit = -Infinity;
  for (let lag = -search; lag <= search; lag++) {
    const value = fit(lag);
    // Of two places that fit as well, the nearer one
    if (value > bestFit + 1e-9 || (Math.abs(value - bestFit) <= 1e-9 && Math.abs(lag) < Math.abs(best))) {
      best = lag;
      bestFit = value;
    }
  }
  if (bestFit < ALIKE_ENOUGH) return { found: false, why: 'unlike' };

  // Between the thousandths: the top of the curve through the best place and its two neighbours
  let fine = best;
  if (best > -search && best < search) {
    const left = fit(best - 1);
    const right = fit(best + 1);
    const bend = left - 2 * bestFit + right;
    if (bend < 0) fine = best + (0.5 * (left - right)) / bend;
  }
  return { found: true, ms: Math.round(fine * 10) / 10, alike: Math.round(bestFit * 100) / 100 };
}

export interface Place {
  seconds: number;
  /** What begins there, for the table. */
  what: string;
}

export interface Comparison {
  rows: (Place & { lag: Lag })[];
  /** The places where the two could be compared. */
  compared: number;
  /** The furthest apart, in milliseconds. 0 when nothing could be compared. */
  worstMs: number;
  /** True when something could be compared and all of it is within the limit. */
  withinLimit: boolean;
  limitMs: number;
}

/** Compares two renders at the given places. `ours` is this engine's, `theirs` the one to hold it against. */
export function compare(ours: AudioSamples, theirs: AudioSamples, places: Place[], limitMs = 10, options: LagOptions = {}): Comparison {
  const first = loudness(theirs);
  const second = loudness(ours);
  const rows = places.map((place) => ({ ...place, lag: lagAt(first, second, place.seconds, options) }));
  const found = rows.flatMap((row) => (row.lag.found ? [Math.abs(row.lag.ms)] : []));
  const worstMs = found.length ? Math.max(...found) : 0;
  return { rows, compared: found.length, worstMs, withinLimit: found.length > 0 && worstMs <= limitMs && !rows.some((row) => !row.lag.found && row.lag.why === 'unlike'), limitMs };
}

/** The comparison as text, ending with a line break. */
export function formatComparison(result: Comparison): string {
  const time = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(3).padStart(6, '0')}`;
  const lines = result.rows.map((row) => {
    const lag = row.lag;
    const said = lag.found
      ? `${lag.ms === 0 ? 'on time' : `${Math.abs(lag.ms).toFixed(1)} ms ${lag.ms > 0 ? 'late' : 'early'}`}${Math.abs(lag.ms) > result.limitMs ? `  <- more than ${result.limitMs} ms` : ''}`
      : lag.why === 'silent' ? 'nothing to hear there in the other file' : lag.why === 'steady' ? 'the sound does not change there: can\'t tell' : 'no place nearby sounds alike  <- not lined up, or not the same sound';
    return `  ${time(row.seconds).padStart(9)}  ${said}${row.what ? `   ${row.what}` : ''}`;
  });
  const unlike = result.rows.filter((row) => !row.lag.found && row.lag.why === 'unlike').length;
  const untold = result.rows.length - result.compared - unlike;
  lines.push(
    '',
    `Clip starts: ${result.rows.length}. Compared: ${result.compared}.${unlike ? ` Not found nearby: ${unlike}.` : ''}${untold ? ` Could not be told (silence, or a steady sound): ${untold}.` : ''}`,
    result.compared ? `Furthest apart: ${result.worstMs.toFixed(1)} ms.` : 'Nothing could be compared.',
    result.withinLimit ? `Every clip start that could be compared is within ${result.limitMs} ms.` : `NOT within ${result.limitMs} ms at every clip start.`,
  );
  return `${lines.join('\n')}\n`;
}
