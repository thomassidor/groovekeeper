// The colour each track is shown in: its own if the project keeps one, and else the colour of what it is.
import { describe, expect, test } from 'vitest';
import { ROLE_NAMES } from '../../../packages/file-import/src/roles.ts';
import { roleColour, spareColour } from '../../../packages/design/src/track-colour.ts';
import type { Project } from '../../../packages/protocol/src/generated.ts';
import { trackColours } from '../src/window/colours.ts';

interface Given {
  name: string;
  kind?: 'audio' | 'bus' | 'return' | 'master';
  colour?: string;
  /** The role of the part the track plays, if it plays one. */
  role?: string;
}

function project(tracks: Given[]): Project {
  const parts = tracks.flatMap((track, i) => (track.role ? [{ id: `prt_${i}`, name: track.name, role: track.role, variants: [] }] : []));
  return {
    parts,
    tracks: tracks.map((track, i) => ({ id: `trk_${i}`, name: track.name, kind: track.kind ?? 'audio', colour: track.colour ?? null, partId: track.role ? `prt_${i}` : null })),
  } as unknown as Project;
}
const shown = (tracks: Given[]): string[] => [...trackColours(project(tracks)).values()];

describe('the colour a track is shown in', () => {
  test('every role the import knows has a colour, and everything of the drum kit has the same one', () => {
    for (const role of ROLE_NAMES) expect(roleColour(role), role).toMatch(/^(0[1-9]|1[0-2])$/);
    expect(new Set(['kick', 'snare', 'hi-hat', 'toms', 'overheads', 'room', 'drums'].map(roleColour)).size).toBe(1);
    expect(roleColour('unknown')).toBeNull();
    expect(roleColour('other')).toBeNull();
  });

  test('without a colour of its own, a track has the colour of what its name says', () => {
    const [kick, snare, bass, guitar, vocal, backing] = shown([{ name: 'Kick' }, { name: 'Snare top' }, { name: 'Bass DI' }, { name: 'Guitar L' }, { name: 'Lead vocal' }, { name: 'BVs' }]);
    expect(kick).toBe(roleColour('kick'));
    expect(snare).toBe(kick);
    expect(bass).toBe(roleColour('bass'));
    expect(guitar).toBe(roleColour('guitar'));
    expect(vocal).toBe(roleColour('vocals'));
    expect(backing).toBe(roleColour('backing vocals'));
    expect(new Set([kick, bass, guitar, vocal, backing]).size).toBe(5);
  });

  test('the role of its part says more than its name', () => {
    expect(shown([{ name: 'Audio 14', role: 'keys' }, { name: 'Guitar', role: 'bass' }])).toEqual([roleColour('keys'), roleColour('bass')]);
    // A role that is no instrument says nothing: the name is asked
    expect(shown([{ name: 'Organ', role: 'unknown' }, { name: 'Shaker', role: 'other' }])).toEqual([roleColour('keys'), roleColour('percussion')]);
  });

  test('a colour the project keeps is shown, as the nearest of the twelve; a grey is neutral', () => {
    expect(shown([{ name: 'Kick', colour: '#0000ff' }, { name: 'Bass', colour: '#808080' }])).toEqual(['09', 'neutral']);
  });

  test('audio tracks of which nothing is known take colours that differ from one to the next', () => {
    const colours = shown([{ name: 'Audio 1' }, { name: 'Kick' }, { name: 'Audio 2' }, { name: 'Take 7' }]);
    expect(colours).toEqual([spareColour(0), roleColour('kick'), spareColour(1), spareColour(2)]);
    expect(new Set(colours).size).toBe(4);
    // Round the twelve and on
    expect(spareColour(12)).toBe(spareColour(0));
    expect(new Set(Array.from({ length: 12 }, (_, n) => spareColour(n))).size).toBe(12);
  });

  test('the master and the returns are neutral; a bus has the colour of what it sums, if its name says so', () => {
    expect(shown([{ name: 'Drums', kind: 'bus' }, { name: 'Group 3', kind: 'bus' }, { name: 'Room', kind: 'return' }, { name: 'Master', kind: 'master' }])).toEqual([roleColour('drums'), 'neutral', 'neutral', 'neutral']);
    // Unless the project keeps a colour for it
    expect(shown([{ name: 'Room', kind: 'return', colour: '#ff0000' }])).toEqual(['02']);
  });

  test('asked twice of the same project, it is worked out once', () => {
    const one = project([{ name: 'Kick' }]);
    expect(trackColours(one)).toBe(trackColours(one));
  });
});
