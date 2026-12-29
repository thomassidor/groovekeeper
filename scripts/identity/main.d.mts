// What the tests of packages/design take from the drawing of the main window, which is plain JavaScript.
export interface Layout {
  size: 'compact' | 'wide';
  W: number;
  H: number;
  top: number;
  agentW: number;
  headW: number;
  detailH: number;
  rulerH: number;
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
}

export function topBar(layout: Layout, scene: Scene): string;
export const scenes: Record<'idle' | 'working' | 'waiting' | 'ab' | 'crash' | 'limit', (layout: Layout) => Scene>;
