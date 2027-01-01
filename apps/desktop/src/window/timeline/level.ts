// What a track is set to at a place in the song: its level or its pan as plainly set, or, where a curve is drawn
// for it, what the curve says there. While a lane is there it is what is heard, and the plain value is not.
import type { AutomationPoint, Track } from '../../../../../packages/protocol/src/generated.ts';

/**
 * A curve's value at a beat: straight lines between the points, the first point's value before it and the last
 * one's after. Two points at the same beat are a jump: from that beat on, the later one's value.
 */
export function valueAt(points: readonly AutomationPoint[], beat: number): number {
  const first = points[0];
  if (!first) return 0;
  if (beat < first.beat) return first.value;
  let at = 0;
  while (at + 1 < points.length && points[at + 1]!.beat <= beat) at++;
  const from = points[at]!;
  const to = points[at + 1];
  if (!to || to.beat <= from.beat) return from.value;
  return from.value + ((to.value - from.value) * (beat - from.beat)) / (to.beat - from.beat);
}

/** A track's level in dB, or its pan from -1 to 1, as it is at a beat. */
export function setAt(track: Pick<Track, 'volumeDb' | 'pan' | 'automation'>, what: 'volume' | 'pan', beat: number): number {
  const lane = track.automation.find((one) => one.target.kind === what && one.points.length > 0);
  return lane ? valueAt(lane.points, beat) : what === 'volume' ? track.volumeDb : track.pan;
}
