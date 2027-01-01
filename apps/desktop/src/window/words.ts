// How the window writes numbers and places (docs/design.md, section 9): one decimal for levels, a real minus sign,
// a space before the unit; a position as bar.beat and as time.
import type { TempoPoint, TimeSignature } from '../../../../packages/protocol/src/generated.ts';

const minus = '\u2212';

/** 1 decimal, with a real minus sign: -6.52 is "−6.5". */
export function number(value: number, decimals = 1): string {
  const text = Math.abs(value).toFixed(decimals);
  // "−0.0" would be a minus for nothing
  return value < 0 && Number(text) !== 0 ? minus + text : text;
}

/** A tempo, as the design writes it: "120 bpm", "92.5 bpm". */
export function tempo(bpm: number): string {
  return `${Number.isInteger(bpm) ? bpm : number(bpm)} bpm`;
}

/** A level: "−6.5 dB". Silence, which the engine gives as −100, is "−∞ dB". */
export function level(db: number): string {
  return db <= -100 ? `${minus}\u221e dB` : `${number(db)} dB`;
}

/** Loudness: "−17.4 LUFS". */
export function loudness(lufs: number): string {
  return `${number(lufs)} LUFS`;
}

/** A true peak: "−1.0 dBTP". */
export function truePeak(db: number): string {
  return `${number(db)} dBTP`;
}

/** How far a measured loudness is from the one aimed for: "2.1 LU under", "on target", "1.2 LU over". */
export function againstTarget(lufs: number, target: number): string {
  const off = Math.round((lufs - target) * 10) / 10;
  if (Math.abs(off) < 0.5) return 'on target';
  return `${number(Math.abs(off))} LU ${off < 0 ? 'under' : 'over'}`;
}

/**
 * How wide a mix is, by how alike its two sides are (1 the same on both, 0 nothing in common, below 0 more
 * opposite than alike, which is lost when the sides are added into one). null: one side is silent.
 */
export function widthWords(alike: number | null): string {
  if (alike === null) return 'one side only';
  if (alike < 0) return 'out of phase';
  if (alike > 0.95) return 'mono';
  if (alike > 0.7) return 'narrow';
  if (alike > 0.3) return 'wide';
  return 'very wide';
}

/** The same on a meter: nothing for mono, full for two sides with nothing in common. */
export function widthValue(alike: number | null): number {
  return alike === null ? 0 : Math.max(0, Math.min(1, 1 - alike));
}

/** A loudness range: "6.2 LU". */
export function loudnessRange(lu: number): string {
  return `${number(lu)} LU`;
}

/** How long something is, in minutes and whole seconds: 212.4 is "3:32". */
export function duration(seconds: number): string {
  const whole = Math.floor(Math.max(0, seconds) + 1e-6);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Time as minutes, seconds and tenths: 60.74 is "1:00.7". Never rounded up to a time that has not come yet. */
export function time(seconds: number): string {
  const tenths = Math.floor(Math.max(0, seconds) * 10 + 1e-6);
  const minutes = Math.floor(tenths / 600);
  const rest = tenths - minutes * 600;
  return `${minutes}:${String(Math.floor(rest / 10)).padStart(2, '0')}.${rest % 10}`;
}

/** The beats, in quarter notes from the start, that have passed after so many seconds. The tempo steps at each point. */
export function beatsAt(tempoMap: readonly TempoPoint[], seconds: number): number {
  let beat = 0;
  let passed = 0;
  let bpm = tempoMap[0]?.bpm ?? 120;

  for (const point of tempoMap.slice(1)) {
    const until = passed + ((point.beat - beat) * 60) / bpm;
    if (seconds < until) break;
    passed = until;
    beat = point.beat;
    bpm = point.bpm;
  }

  return beat + ((Math.max(0, seconds) - passed) * bpm) / 60;
}

/** A place as bar.beat, both counted from 1: beat 5 of a song in 4/4 is "2.2". */
export function barBeat(beats: number, signature: TimeSignature): string {
  const beatLength = 4 / signature.denominator;
  const beatsPerBar = signature.numerator * beatLength;
  // A place worked out from seconds can land a hair before the beat it is on
  const at = Math.max(0, beats) + 1e-9;
  const bar = Math.floor(at / beatsPerBar);
  const beat = Math.floor((at - bar * beatsPerBar) / beatLength);
  return `${bar + 1}.${beat + 1}`;
}

/** "1 clip", "3 clips". */
export function count(amount: number, one: string, many = `${one}s`): string {
  return `${amount} ${amount === 1 ? one : many}`;
}

/** A number as short as it is: "30", "2.5". */
export function plain(value: number, decimals = 1): string {
  return Number.isInteger(value) ? String(value).replace('-', minus) : number(value, decimals);
}

/** A frequency: "80 Hz", "3.1 kHz". */
export function frequency(hz: number): string {
  return hz < 1000 ? `${plain(Math.round(hz * 10) / 10)} Hz` : `${number(hz / 1000)} kHz`;
}

/** Where a track sits from left to right, from -1 to 1: "centre", "25 L", "100 R". */
export function pan(value: number): string {
  const part = Math.round(Math.abs(value) * 100);
  return part === 0 ? 'centre' : `${part} ${value < 0 ? 'L' : 'R'}`;
}
