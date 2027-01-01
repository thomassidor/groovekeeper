// The flair pick of the brief: what the model is told for each pick, how the pick follows the arrangement's, and
// what tells a section that comes back as a copy. No engine is needed for any of it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import type { Project } from '../../protocol/src/index.ts';
import { Director, flairFor, flairNames, flairs, presets, stageInstructions, stages, usualLimits } from '../src/index.ts';
import { repeatsAlike } from '../src/session.ts';

describe('the flair pick', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'gk-agent-flair-'));
  afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  test('Arrange is told what the pick means, and no other stage hears of it', () => {
    const told = (flair?: (typeof flairs)[number]): string => stageInstructions('arrange', usualLimits, presets.streaming, 'improve', flair);
    expect(flairs.map((flair) => flairNames[flair])).toEqual(['None', 'A little', 'Plenty']);
    // Left out, as an outside client's stage is when nobody picked: hands off
    expect(told()).toBe(told('none'));
    expect(told('none')).toContain('Flair: none. The user wants nothing added for its own sake.');
    expect(told('none')).not.toContain('A way in and a way out');

    expect(told('little')).toContain('Flair: a little.');
    expect(told('little')).toContain('differs from the time before in one thing, and only one');
    expect(told('little')).toContain('A way in and a way out');
    expect(told('little')).not.toContain('A breakdown');

    expect(told('plenty')).toContain('Flair: plenty.');
    expect(told('plenty')).toContain('in one or two things');
    expect(told('plenty')).toContain('A breakdown: if the song has no quiet section before its last full one');
    // The moments are part of it, and all of it where the arrangement is kept
    expect(told('none')).not.toContain('add_moment');
    expect(told('little')).toContain('- Moments: once the sections stand, call `get_moments`. At up to three changes of section');
    expect(told('plenty')).toContain('- Moments: once the sections stand, call `get_moments`. At each change of section where a move helps');
    const only = (flair: (typeof flairs)[number]): string => stageInstructions('arrange', usualLimits, presets.streaming, 'new', flair, true);
    expect(only('little')).toMatch(/^Stage: Arrange, the moments only\. The user keeps the arrangement/);
    expect(only('little')).toContain('Flair: a little. Moments: once the sections stand');
    expect(only('plenty')).toContain('Flair: plenty. Moments: once the sections stand');
    expect(only('little')).not.toContain('A way in and a way out');
    expect(only('little')).not.toMatch(/\{\{|\}\}/);
    // Without flair there are no moments to be the stage's only work
    expect(only('none')).toBe(stageInstructions('arrange', usualLimits, presets.streaming, 'new', 'none'));

    // It stands after the goals and before what a goal of an edit is, and nothing is left unfilled in any stage
    for (const flair of flairs) {
      const text = told(flair);
      expect(text.indexOf('6. No section is silent.')).toBeLessThan(text.indexOf('Flair: '));
      expect(text.indexOf('Flair: ')).toBeLessThan(text.indexOf('A goal for an edit in this stage'));
      for (const stage of stages) expect(stageInstructions(stage, usualLimits, presets.streaming, 'new', flair)).not.toMatch(/\{\{|\}\}/);
    }
    for (const stage of ['prepare', 'mix', 'master'] as const) expect(stageInstructions(stage, usualLimits, presets.streaming, 'new', 'plenty')).not.toContain('Flair');
  });

  test('it starts at a little, and at none where the arrangement is kept; it is the user\'s until Arrange has begun', () => {
    expect([flairFor('keep'), flairFor('improve'), flairFor('new')]).toEqual(['none', 'little', 'little']);
    const director = new Director({ engine: {} as never, backend: 'fake' });
    expect(director.progress).toMatchObject({ arrangement: 'keep', flair: 'none' });
    expect(director.progress.stages.find((one) => one.stage === 'arrange')!.status).toBe('skipped');
    // With the arrangement kept, flair is the moments alone: there is an Arrange stage for them
    director.configure({ flair: 'plenty' });
    expect(director.progress.flair).toBe('plenty');
    expect(director.progress.stages.find((one) => one.stage === 'arrange')!.status).toBe('todo');

    director.configure({ arrangement: 'improve' });
    expect(director.progress).toMatchObject({ arrangement: 'improve', flair: 'little' });
    director.configure({ flair: 'plenty' });
    expect(director.progress.flair).toBe('plenty');
    // Something else set: the pick stays
    director.configure({ mode: 'finish', arrangement: 'improve' });
    expect(director.progress.flair).toBe('plenty');
    // Another arrangement: the pick starts anew
    director.configure({ arrangement: 'new' });
    expect(director.progress.flair).toBe('little');
    director.configure({ arrangement: 'new', flair: 'none' });
    expect(director.progress).toMatchObject({ arrangement: 'new', flair: 'none' });
    director.configure({ arrangement: 'keep' });
    expect(director.progress).toMatchObject({ arrangement: 'keep', flair: 'none' });
    expect(director.progress.stages.find((one) => one.stage === 'arrange')!.status).toBe('skipped');
  });

  test('the pick is kept with the project, and a project from before there was one opens with where the pick starts', () => {
    const runs = join(scratch, 'runs');
    const first = new Director({ engine: {} as never, backend: 'fake', runsFolder: runs, skip: [] });
    expect(first.progress).toMatchObject({ arrangement: 'new', flair: 'little' });
    first.configure({ flair: 'plenty' });
    expect(new Director({ engine: {} as never, backend: 'fake', runsFolder: runs, skip: [] }).progress).toMatchObject({ arrangement: 'new', flair: 'plenty' });

    // As the app wrote it before: no pick in the file
    const file = join(runs, 'progress.json');
    const kept = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    delete kept.flair;
    writeFileSync(file, JSON.stringify({ ...kept, arrangement: 'improve' }));
    expect(new Director({ engine: {} as never, backend: 'fake', runsFolder: runs }).progress).toMatchObject({ arrangement: 'improve', flair: 'little' });
    writeFileSync(file, JSON.stringify({ ...kept, arrangement: 'keep', flair: 'plenty', moments: [{ id: 'mom_1' }, 7] }));
    expect(new Director({ engine: {} as never, backend: 'fake', runsFolder: runs }).progress).toMatchObject({ arrangement: 'keep', flair: 'plenty', moments: [] });
    delete kept.flair;
    writeFileSync(file, JSON.stringify({ ...kept, arrangement: 'keep' }));
    expect(new Director({ engine: {} as never, backend: 'fake', runsFolder: runs }).progress).toMatchObject({ arrangement: 'keep', flair: 'none' });
    writeFileSync(file, JSON.stringify({ ...kept, arrangement: 'new', flair: 'a lot' }));
    expect(new Director({ engine: {} as never, backend: 'fake', runsFolder: runs }).progress).toMatchObject({ arrangement: 'new', flair: 'little' });
  });

  test('a section that comes back is a copy when it plays the same recordings at the same places, for as long', () => {
    // Four beats to the bar; two tracks; sections of two bars
    const clip = (assetId: string, startBeats: number, lengthSeconds = 4, offsetSeconds = 0): unknown => ({ id: `clp_${assetId}_${startBeats}`, assetId, startBeats, offsetSeconds, lengthSeconds });
    const song = (sections: Array<[name: string, startBar: number, lengthBars?: number]>, bass: unknown[], drums: unknown[]): Project =>
      ({
        timeSignature: { numerator: 4, denominator: 4 },
        sections: sections.map(([name, startBar, lengthBars = 2]) => ({ id: `sec_${startBar}`, name, startBar, lengthBars, choices: [] })),
        tracks: [
          { id: 'trk_bass', clips: bass },
          { id: 'trk_drums', clips: drums },
        ],
      }) as unknown as Project;
    const three: Array<[string, number]> = [['Verse 1', 1], ['Chorus', 3], ['Verse 2', 5]];

    // The second verse plays what the first played
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8), clip('a', 16)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([['Verse 2', 'Verse 1']]);
    // …and not with another take of the bass, with the bass held back a bar, with less of it, or from another place in the file
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8), clip('c', 16)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([]);
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8), clip('a', 20)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([]);
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8), clip('a', 16, 2)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([]);
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8), clip('a', 16, 4, 1)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([]);
    // …nor with a part left out
    expect(repeatsAlike(song(three, [clip('a', 0), clip('b', 8)], [clip('d', 0), clip('d', 8), clip('d', 16)]))).toEqual([]);

    // Each is held against the one before it of its kind, whatever its number is written like, and in the song's order
    const many: Array<[string, number, number?]> = [['Chorus 3', 9], ['verse', 1], ['Chorus', 3], ['Verse #2', 5], ['CHORUS 2', 7], ['Outro', 11]];
    const same = [0, 8, 16, 24, 32, 40].map((beat) => clip('a', beat));
    expect(repeatsAlike(song(many, same, []))).toEqual([['Verse #2', 'verse'], ['CHORUS 2', 'Chorus'], ['Chorus 3', 'CHORUS 2']]);
    // A section of another length is not a copy, and neither are two sections in which nothing plays
    expect(repeatsAlike(song([['Verse 1', 1], ['Verse 2', 3, 4]], [clip('a', 0), clip('a', 8)], []))).toEqual([]);
    expect(repeatsAlike(song([['Break 1', 1], ['Break 2', 3]], [], []))).toEqual([]);
    expect(repeatsAlike(song([], [], []))).toEqual([]);
  });
});
