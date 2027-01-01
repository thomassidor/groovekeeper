// What the timeline shows, apart from how it is painted: places in beats, levels and values from 0 to 1, and how
// far it is zoomed and scrolled. The app makes one of these from the project; the painter (paint.ts) draws it.

/** A stretch of audio on a row. */
export interface TimelineClip {
  fromBeat: number;
  toBeat: number;
  /** How loud the clip is between two beats, from 0 to 1: what its waveform shows. */
  level: (fromBeat: number, toBeat: number) => number;
}

export interface TimelineRow {
  /** One of the twelve track colours, "01" to "12", or "neutral". */
  colour: string;
  /** A bus, a return or the master: a sum, drawn fainter and without a body. */
  bus: boolean;
  /** Left as is: its clips have a dashed edge. */
  locked: boolean;
  clips: readonly TimelineClip[];
  /**
   * How many times taller its waveform is drawn than its levels say: for a quiet recording, which would be a flat
   * line. As a function it is asked when the row is painted, and not for a row that is out of sight.
   */
  waveGain?: number | (() => number);
  /** A curve over the row, values from 0 (the foot of the row) to 1, or null. */
  automation: ReadonlyArray<{ beat: number; value: number }> | null;
  /** The AI is writing this curve. */
  automationNow?: boolean;
}

export interface TimelineSection {
  name: string;
  /** The number of its first bar, as the ruler shows it. */
  bar: number;
  startBeat: number;
  lengthBeats: number;
}

/** The energy line: how loud the whole song is, bar by bar. */
export interface TimelineEnergy {
  /** Each bar from the first, from 0 (the foot of the band) to 1. null: nothing sounds in it, and the line breaks. */
  bars: ReadonlyArray<number | null>;
  /** The same as it was before a change that is being made or looked at. Drawn dashed. */
  before?: ReadonlyArray<number | null> | null;
  /** The AI is changing the song: the line is in its colour. */
  changing?: boolean;
  /** A section whose loudness is read out in its box, in place of the number of its bar. */
  read?: { startBeat: number; words: string } | null;
  /** The moments: a mark at the beat each leads into. waiting: for the user's word. now: being tried again. */
  marks?: ReadonlyArray<{ beat: number; kind: 'waiting' | 'now' | 'kept' }>;
}

export interface TimelineScene {
  /**
   * The size of the picture, in CSS pixels. The ruler is its top `rulerHeight`: the sections, and under them the
   * energy line's band, `energyHeight` high. Rows follow, `rowHeight` each.
   */
  width: number;
  height: number;
  rulerHeight: number;
  /** How much of the ruler's foot is the energy line's band. Left out or 0: there is none. */
  energyHeight?: number;
  /** What the band shows. null or left out: nothing is measured yet, and the band is empty. */
  energy?: TimelineEnergy | null;
  rowHeight: number;
  pxPerBeat: number;
  /** How far the picture is scrolled: to the right, in pixels, and down (the ruler stays). */
  scrollX: number;
  scrollY: number;
  beatsPerBar: number;
  /** Where the song ends: the grid is drawn up to here. */
  lengthBeats: number;
  sections: readonly TimelineSection[];
  rows: readonly TimelineRow[];
  playheadBeat: number | null;
  /** The stretch that is played round and round. It is the person's, so it is in the text colour. */
  loop: { fromBeat: number; toBeat: number } | null;
  /** The bars the AI is measuring. */
  measuring: { fromBeat: number; toBeat: number } | null;
  /** The row the AI is changing. */
  now: number | null;
  /** One row by itself, as the gallery shows a clip: no ruler, no line under the row. */
  bare?: boolean;
  /**
   * For a picture that is scrolled and zoomed, as the app's is: the ruler has the number of the bar at grid lines
   * too, not only where a section starts, and a section's name stays in sight while any of its box is.
   */
  barNumbers?: boolean;
}

/** Where a beat is in the picture, from its left edge. */
export const xOfBeat = (scene: Pick<TimelineScene, 'pxPerBeat' | 'scrollX'>, beat: number): number => beat * scene.pxPerBeat - scene.scrollX;

/** The beat at a place in the picture. Never before the start. */
export const beatAtX = (scene: Pick<TimelineScene, 'pxPerBeat' | 'scrollX'>, x: number): number => Math.max(0, (x + scene.scrollX) / scene.pxPerBeat);

/** Where a row begins in the picture, from its top edge. */
export const topOfRow = (scene: Pick<TimelineScene, 'rulerHeight' | 'rowHeight' | 'scrollY'>, row: number): number => scene.rulerHeight + row * scene.rowHeight - scene.scrollY;

/** The row at a place in the picture: null in the ruler and below the last row. */
export function rowAtY(scene: Pick<TimelineScene, 'rulerHeight' | 'rowHeight' | 'scrollY' | 'rows'>, y: number): number | null {
  if (y < scene.rulerHeight) return null;
  const row = Math.floor((y - scene.rulerHeight + scene.scrollY) / scene.rowHeight);
  return row < scene.rows.length ? row : null;
}

/**
 * How many bars lie between two grid lines: the smallest of 1, 2, 4, 8 … that leaves them at least 28 pixels
 * apart. (The design draws a line every 4 bars, both where a bar is 8 pixels wide and where it is 13.)
 */
export function gridBars(pxPerBar: number): number {
  let bars = 1;
  while (bars * pxPerBar < 28) bars *= 2;
  return bars;
}

/** How far the picture can be scrolled: to where the song's end is at the right edge, and the last row at the foot. */
export function scrollLimits(scene: Pick<TimelineScene, 'width' | 'height' | 'rulerHeight' | 'rowHeight' | 'pxPerBeat' | 'lengthBeats' | 'rows'>): { x: number; y: number } {
  return {
    x: Math.max(0, scene.lengthBeats * scene.pxPerBeat - scene.width),
    y: Math.max(0, scene.rows.length * scene.rowHeight - (scene.height - scene.rulerHeight)),
  };
}

/**
 * Zooming about a place: the beat under `x` stays under it. Gives the new scale and scroll, kept inside what
 * `least` and `most` pixels a beat allow.
 */
export function zoomAbout(scene: Pick<TimelineScene, 'pxPerBeat' | 'scrollX'>, x: number, factor: number, least: number, most: number): { pxPerBeat: number; scrollX: number } {
  const pxPerBeat = Math.min(most, Math.max(least, scene.pxPerBeat * factor));
  const beat = (x + scene.scrollX) / scene.pxPerBeat;
  return { pxPerBeat, scrollX: Math.max(0, beat * pxPerBeat - x) };
}
