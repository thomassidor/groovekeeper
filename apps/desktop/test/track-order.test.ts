// The order the window shows a project's tracks in: a bus above its tracks, the returns by the master.
import { describe, expect, test } from 'vitest';
import type { Project, Track } from '../../../packages/protocol/src/index.ts';
import { inShownOrder, shownOrder } from '../src/window/track-order.ts';

const track = (id: string, kind: Track['kind'], outputTrackId: string | null = null): Track => ({ id, kind, name: id, outputTrackId }) as unknown as Track;
const names = (tracks: Track[]): string[] => shownOrder(tracks).map((one) => `${'  '.repeat(one.depth)}${tracks[one.index]!.id}`);

describe('the order tracks are shown in', () => {
  test('a bus stands above the tracks that play into it, where the first of them stood; returns stand by the master', () => {
    const tracks = [
      track('in', 'audio', 'euro'),
      track('drums', 'bus'),
      track('kick', 'audio', 'drums'),
      track('snare', 'audio', 'drums'),
      track('reverb', 'return'),
      track('delay', 'return'),
      track('flair', 'bus'),
      track('space', 'audio', 'flair'),
      track('alone', 'audio'),
      track('euro', 'bus'),
      track('master', 'master'),
    ];
    expect(names(tracks)).toEqual(['euro', '  in', 'drums', '  kick', '  snare', 'flair', '  space', 'alone', 'reverb', 'delay', 'master']);
    // Every track once, and each says where it is in the project's own list
    expect(shownOrder(tracks).map((one) => one.index).sort((a, b) => a - b)).toEqual(tracks.map((_, i) => i));
    const project = { id: 'p', tracks } as unknown as Project;
    expect(inShownOrder(project).tracks.map((one) => one.id)).toEqual(['euro', 'in', 'drums', 'kick', 'snare', 'flair', 'space', 'alone', 'reverb', 'delay', 'master']);
  });

  test('a bus of buses is two deep, and a project that is in that order already is the same project', () => {
    const tracks = [track('all', 'bus'), track('drums', 'bus', 'all'), track('kick', 'audio', 'drums'), track('bass', 'audio', 'all'), track('master', 'master')];
    expect(names(tracks)).toEqual(['all', '  drums', '    kick', '  bass', 'master']);
    const project = { id: 'p', tracks } as unknown as Project;
    expect(inShownOrder(project)).toBe(project);
  });

  test('what plays into a track that is not there, into a return or round in a ring stands by itself', () => {
    expect(names([track('a', 'audio', 'gone'), track('b', 'audio', 'room'), track('room', 'return'), track('master', 'master')])).toEqual(['a', 'b', 'room', 'master']);
    const ring = [track('x', 'bus', 'y'), track('y', 'bus', 'x'), track('k', 'audio', 'x'), track('master', 'master')];
    expect(shownOrder(ring).map((one) => one.index).sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  });
});
