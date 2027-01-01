// What the tests of packages/design take from the drawing of the main window, which is plain JavaScript.
export interface Layout {
  size: 'compact' | 'wide';
  W: number;
  H: number;
  top: number;
  agentW: number;
  headW: number;
  detailH: number;
  /** The sections and, under them, the energy line's band. */
  rulerH: number;
  energyH: number;
  rowH: number;
}

/** What a drawn scene of the main window shows. Only what the tests read is named here. */
export interface Scene {
  bar: string;
  time: string;
  lufs: string;
  peak: string;
  level: number;
  transport: 'play' | 'stop';
  loop?: boolean;
  stages: Array<[name: string, state: 'now' | 'changed' | 'waiting' | 'kept' | 'reverted' | 'paused' | 'failed' | 'todo', note: string]>;
  /** What the timeline shows: where the playhead is, as a bar. */
  timeline: { playhead: number };
  /** What the AI is doing to a track, or did, by the track's id. */
  states?: Record<string, 'now' | 'changed' | 'waiting' | 'kept' | 'reverted' | 'paused' | 'failed'>;
  /** The ids of the selected track and of the one that is soloed. */
  selected?: string;
  solo?: string;
  toast?: string;
}

export function topBar(layout: Layout, scene: Scene): string;
export function eqGraph(w: number, h: number, options?: { mode?: 'now' | 'done' | 'plain'; cut?: boolean; hp?: number }): string;
export function spectrumGraph(w: number, h: number, options?: { mode?: 'now' | 'done'; band?: string; both?: boolean; seed?: number }): string;
/** The panel under the timeline: what is picked, as cards. */
export function detail(layout: Layout, scene: Scene): string;
/** The panel on the right: the brief, what the AI did and says, and the buttons. */
export function agent(layout: Layout, scene: Scene): string;
/** The timeline's panel: the track names on the left, the lanes with the drawn timeline on the right. */
export function trackArea(layout: Layout, scene: Scene): string;
export const scenes: Record<'idle' | 'working' | 'waiting' | 'ab' | 'crash' | 'limit', (layout: Layout) => Scene>;
