// What was measured of the mix and of the picked track, and what is to be measured next. The store (store.ts) asks
// the engine a moment after the project last changed; this says what for. By itself, so that it can be tested
// without a window.
import type { Analysis, Project } from '../../../../packages/protocol/src/generated.ts';
import { spectrumHz } from '../../../../packages/design/src/graph-places.ts';

export interface Measured {
  /** The whole mix, and the revision of the project it is of. */
  mix: { revision: number; analysis: Analysis } | null;
  /**
   * The picked track alone: after its devices and fader, and before them. Each with the revision it is of: when the
   * project changes, the older one stays to be seen until the new one is there.
   */
  track: { trackId: string; revision: number; after: Analysis; before: Analysis | null; beforeRevision: number | null } | null;
}

export const nothingMeasured: Measured = { mix: null, track: null };

export type Want = { what: 'mix' } | { what: 'track'; trackId: string; where: 'output' | 'source' };

/** The name a want is remembered by when the engine says there is nothing to measure of it. */
export function wantKey(want: Want): string {
  return want.what === 'mix' ? 'mix' : `${want.where}:${want.trackId}`;
}

/**
 * What is to be measured next, if anything: the mix first, then the picked track after its devices, then before
 * them. `givenUp`: what the engine refused to measure, and at which revision; it is not asked again until the
 * project has changed.
 */
export function wanted(project: Project | null, selected: string | null, measured: Measured, givenUp: ReadonlyMap<string, number>): Want | null {
  if (!project || !project.tracks.some((track) => track.clips.length > 0)) return null;
  const open = (want: Want): boolean => givenUp.get(wantKey(want)) !== project.revision;

  const mix: Want = { what: 'mix' };
  if (measured.mix?.revision !== project.revision && open(mix)) return mix;

  // The master is the mix
  const track = project.tracks.find((one) => one.id === selected);
  if (!track || track.kind === 'master') return null;
  const mine = measured.track?.trackId === track.id ? measured.track : null;
  const after: Want = { what: 'track', trackId: track.id, where: 'output' };
  if (mine?.revision !== project.revision) return open(after) ? after : null;
  const before: Want = { what: 'track', trackId: track.id, where: 'source' };
  if (mine.beforeRevision !== project.revision && open(before)) return before;
  return null;
}

/** What is measured, with a new measurement put in. */
export function withMeasured(measured: Measured, want: Want, revision: number, analysis: Analysis): Measured {
  if (want.what === 'mix') return { ...measured, mix: { revision, analysis } };
  const mine = measured.track?.trackId === want.trackId ? measured.track : null;
  if (want.where === 'output') return { ...measured, track: { trackId: want.trackId, revision, after: analysis, before: mine?.before ?? null, beforeRevision: mine?.beforeRevision ?? null } };
  // "Before" without an "after" to go with it is nothing to show
  return mine ? { ...measured, track: { ...mine, before: analysis, beforeRevision: revision } } : measured;
}

/**
 * The levels a spectrum graph draws, from what was measured. The graph has 31 bands from 20 Hz, the measurement 30
 * from 25 Hz: the lowest is drawn as the one above it. The graph's scale is fixed, from −14 dB at its top, and a
 * track can be at any level: all of it is moved so that the fullest band of `top` stands 3 dB under the top. What is
 * read off the graph is the shape, and how two lines differ.
 */
export function graphLevels(spectrum: readonly number[], top: readonly number[] = spectrum): number[] {
  const shift = -17 - Math.max(...top);
  return spectrumHz.map((_, i) => (spectrum[Math.max(0, i - 1)] ?? -120) + shift);
}

/** The band with the most in it, as its centre in Hz. null: there is nothing in any. */
export function fullestBand(analysis: Analysis): number | null {
  const most = Math.max(...analysis.spectrum);
  return most <= -100 ? null : (analysis.bandsHz[analysis.spectrum.indexOf(most)] ?? null);
}
