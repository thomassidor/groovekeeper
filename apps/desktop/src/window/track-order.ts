// The order the window shows a project's tracks in. The project keeps them in the order they were made or brought
// in, which says little: a bus the AI made stands at the end, far from the tracks that play into it, and a return
// stands wherever it was made. Shown, a bus stands above its tracks, which are indented under it, and the returns
// stand at the bottom, by the master, as send effects do on a mixing desk. Only the showing: the project is not
// changed, and nothing that is sent to the engine goes by a place in a list.
import type { Project, Track } from '../../../../packages/protocol/src/generated.ts';

export interface Shown {
  /** Where the track is in the project's own list: what the engine counts by (the levels of playback). */
  index: number;
  /** How deep it stands under a bus it plays into: 0 for a track that plays into none. */
  depth: number;
}

export function shownOrder(tracks: readonly Track[]): Shown[] {
  const bus = new Map(tracks.flatMap((track, index) => (track.kind === 'bus' ? [[track.id, index] as const] : [])));
  // The bus a track plays into, if it is one that is there (and not itself)
  const into = (track: Track): number | null => {
    if (track.kind !== 'audio' && track.kind !== 'bus') return null;
    const at = track.outputTrackId ? bus.get(track.outputTrackId) : undefined;
    return at === undefined || tracks[at] === track ? null : at;
  };
  const members = new Map<number, number[]>();
  tracks.forEach((track, index) => {
    const at = into(track);
    if (at !== null) members.set(at, [...(members.get(at) ?? []), index]);
  });
  // The top of the tree a track stands in: the bus that plays into no other. (A ring of buses, which the engine
  // does not let be made, has no top: its tracks stand where they are.)
  const topOf = (index: number): number => {
    const seen = new Set<number>();
    let at = index;
    for (;;) {
      const next = into(tracks[at]!);
      if (next === null) return at;
      if (seen.has(at)) return index;
      seen.add(at);
      at = next;
    }
  };
  const out: Shown[] = [];
  const done = new Set<number>();
  const put = (index: number, depth: number): void => {
    if (done.has(index)) return;
    done.add(index);
    out.push({ index, depth });
    for (const member of members.get(index) ?? []) put(member, depth + 1);
  };
  // A tree stands where the first of its tracks stood
  tracks.forEach((track, index) => {
    if (track.kind === 'audio' || track.kind === 'bus') put(topOf(index), 0);
  });
  // (What a ring left out)
  tracks.forEach((track, index) => {
    if (track.kind === 'audio' || track.kind === 'bus') put(index, 0);
  });
  tracks.forEach((track, index) => {
    if (track.kind === 'return') put(index, 0);
  });
  tracks.forEach((_track, index) => put(index, 0));
  return out;
}

/** The project with its tracks in the order they are shown in. The same project when that is the order it has. */
export function inShownOrder(project: Project, order: readonly Shown[] = shownOrder(project.tracks)): Project {
  return order.every((one, at) => one.index === at) ? project : { ...project, tracks: order.map((one) => project.tracks[one.index]!) };
}
