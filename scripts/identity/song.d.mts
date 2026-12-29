/** The made-up song the drawings show. */
export const SONG: { name: string; bars: number; bpm: number; key: string; length: string; rate: string };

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
  /** The keys of the sections it plays in. */
  on?: string;
  /** For a bus, a return or the master: the tracks it sums. */
  children?: string[];
  automation?: boolean;
  level: number;
}

export const sections: SongSection[];
export const tracks: SongTrack[];
/** How loud a track is at a bar (counted from 1, with a fraction), from 0 to 1. */
export function levelAt(track: SongTrack, bar: number): number;
/** How the lead vocal's level is ridden: a value from 0 to 1 at a bar. */
export function rides(): Array<{ bar: number; value: number }>;
