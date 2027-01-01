// The proposal as commands: checked as data here, and against the real engine in engine-import.test.ts.
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { planFileImport, propose } from '../src/index.ts';

function counter(): (kind: string) => string {
  let n = 0;
  return (kind) => `${kind}_${String(++n).padStart(12, '0')}`;
}

describe('a proposal as commands', () => {
  test('every part gets its variants, and a track that plays the first of them from the start', () => {
    const proposal = propose(['bass_01.wav', 'bass_02.wav', 'drums/kick.wav', 'drums/snare.wav']);
    const plan = planFileImport(proposal, { root: '/music/song', projectFolder: '/projects/Song', name: 'Song', bpm: 96, newId: counter() });

    expect(plan.create).toEqual({ folder: '/projects/Song', name: 'Song', source: 'files', bpm: 96 });
    expect(plan.batches).toHaveLength(1);
    const id = (n: number, kind: string): string => `${kind}_${String(n).padStart(12, '0')}`;
    expect(plan.batches[0]).toEqual([
      { command: 'part.create', params: { name: 'bass', role: 'bass', id: id(1, 'prt') } },
      { command: 'asset.import', params: { path: resolve('/music/song', 'bass_01.wav'), id: id(2, 'ast') } },
      { command: 'part.assignVariant', params: { partId: id(1, 'prt'), assetId: id(2, 'ast'), name: '01', id: id(3, 'var') } },
      { command: 'asset.import', params: { path: resolve('/music/song', 'bass_02.wav'), id: id(4, 'ast') } },
      { command: 'part.assignVariant', params: { partId: id(1, 'prt'), assetId: id(4, 'ast'), name: '02', id: id(5, 'var') } },
      { command: 'track.create', params: { kind: 'audio', name: 'bass', partId: id(1, 'prt'), id: id(6, 'trk') } },
      { command: 'clip.add', params: { trackId: id(6, 'trk'), assetId: id(2, 'ast'), at: { beats: 0 }, id: id(7, 'clp') } },
      { command: 'part.create', params: { name: 'kick', role: 'kick', id: id(8, 'prt') } },
      { command: 'asset.import', params: { path: resolve('/music/song', 'drums/kick.wav'), id: id(9, 'ast') } },
      { command: 'part.assignVariant', params: { partId: id(8, 'prt'), assetId: id(9, 'ast'), name: 'drums', id: id(10, 'var') } },
      { command: 'track.create', params: { kind: 'audio', name: 'kick', partId: id(8, 'prt'), id: id(11, 'trk') } },
      { command: 'clip.add', params: { trackId: id(11, 'trk'), assetId: id(9, 'ast'), at: { beats: 0 }, id: id(12, 'clp') } },
      { command: 'part.create', params: { name: 'snare', role: 'snare', id: id(13, 'prt') } },
      { command: 'asset.import', params: { path: resolve('/music/song', 'drums/snare.wav'), id: id(14, 'ast') } },
      { command: 'part.assignVariant', params: { partId: id(13, 'prt'), assetId: id(14, 'ast'), name: 'drums', id: id(15, 'var') } },
      { command: 'track.create', params: { kind: 'audio', name: 'snare', partId: id(13, 'prt'), id: id(16, 'trk') } },
      { command: 'clip.add', params: { trackId: id(16, 'trk'), assetId: id(14, 'ast'), at: { beats: 0 }, id: id(17, 'clp') } },
      { command: 'part.linkVariantSet', params: { variantIds: [id(10, 'var'), id(15, 'var')], variantSetId: id(18, 'set') } },
    ]);
  });

  test('a name longer than the engine takes is cut to 200 characters', () => {
    const long = 'x'.repeat(260);
    const plan = planFileImport(propose([`${long}.wav`]), { root: '/music/song', projectFolder: '/projects/Song', name: 'Song', bpm: 96, newId: counter() });
    const names = plan.batches.flat().map((item) => (item.params as { name?: string }).name).filter((name): name is string => name !== undefined);
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) expect(Array.from(name).length).toBeLessThanOrEqual(200);
    expect(names[0]).toBe('x'.repeat(200));
  });

  test('the ids it makes up are ones the engine takes, and no two are the same', () => {
    const plan = planFileImport(propose(['a/kick.wav', 'a/snare.wav', 'bass.wav']), { root: '.', projectFolder: 'p', name: 'Song' });
    const ids = plan.batches.flat().flatMap((item) => Object.entries(item.params).filter(([key]) => key === 'id' || key === 'variantSetId').map(([, value]) => value as string));
    for (const id of ids) expect(id).toMatch(/^(ast|prt|var|trk|clp|set)_[0-9a-z]{12}$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('more than 500 commands go in several batches, none of which splits a part from its first clip wrongly', () => {
    const paths = Array.from({ length: 150 }, (_, n) => `part ${n}/one.wav`);
    const plan = planFileImport(propose(paths), { root: '.', projectFolder: 'p', name: 'Many' });
    expect(plan.batches.map((batch) => batch.length)).toEqual([500, 250]);
    // Whatever a later batch refers to was made in an earlier one or in itself
    const made = new Set<string>();
    for (const item of plan.batches.flat()) {
      for (const key of ['partId', 'assetId', 'trackId'] as const) {
        const needs = (item.params as Record<string, unknown>)[key];
        if (typeof needs === 'string') expect(made.has(needs)).toBe(true);
      }
      made.add((item.params as { id: string }).id);
    }
  });

  test('a path that is already whole is taken as it is', () => {
    const whole = resolve('/elsewhere/bass.wav');
    const plan = planFileImport(propose([whole]), { root: '/music/song', projectFolder: 'p', name: 'Song' });
    expect(plan.batches[0]![1]).toMatchObject({ command: 'asset.import', params: { path: whole } });
  });

  test('nothing to bring in: the project is made and no batch is sent', () => {
    expect(planFileImport(propose(['notes.txt']), { root: '.', projectFolder: 'p', name: 'Empty' }).batches).toEqual([]);
  });
});
