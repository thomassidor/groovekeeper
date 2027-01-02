/** The made-up song the drawings show. */
export const SONG: { name: string; bars: number; bpm: number; key: string; length: string; rate: string; readLufs: string };

export interface SongSection {
  name: string;
  key: string;
  /** Its first bar, counted from 1. */
  start: number;
  bars: number;
  energy: number;
}

export interface SongTrack {
  id: string;
  name: string;
  /** A track colour: "01" to "12", or "neutral". */
  colour: string;
  kind: 'audio' | 'bus' | 'return' | 'master';
  /** How deep it stands under a bus it plays into: 1 for a track of a bus. */
  depth?: number;
  /** The keys of the sections it plays in. */
  on?: string;
  /** For a bus, a return or the master: the tracks it sums. */
  children?: string[];
  automation?: boolean;
  level: number;
  /** The level it is set to, in dB. */
  db: number;
  /** Where it sits from left to right, from -1 to 1. */
  pan: number;
}

export const sections: SongSection[];
export const tracks: SongTrack[];
/** How loud a track is at a bar (counted from 1, with a fraction), from 0 to 1. */
export function levelAt(track: SongTrack, bar: number): number;
/** How loud the whole song is in each bar, from 0 to 1. `flat`: as it was before it was arranged. */
export function energy(options?: { flat?: boolean }): number[];
/** How the lead vocal's level is ridden: a value from 0 to 1 at a bar. */
export function rides(): Array<{ bar: number; value: number }>;
