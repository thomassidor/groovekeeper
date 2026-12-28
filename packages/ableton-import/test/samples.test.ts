// File references: checked for existence only, and only inside the project folder or a folder
// the caller approved. The Sets and files are made up (see made-up.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { realpathSync } from 'node:fs';
import { mkdir, symlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { readLiveSet } from '../src/index.ts';
import { SampleChecker, fileName, isInside } from '../src/samples.ts';
import { MadeUpProject, audioClip, liveSet, track } from './made-up.ts';

// Every question the reader asks the disk about a path goes through these two functions.
// The tests look at which paths were asked about.
const asked = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const noting = <A extends unknown[], R>(call: (...args: A) => R) => (...args: A): R => {
    asked.push(String(args[0]));
    return call(...args);
  };
  const mocked = { ...real, realpath: noting(real.realpath), stat: noting(real.stat) };
  return { ...mocked, default: mocked };
});

let project: MadeUpProject;
let elsewhere: MadeUpProject;
beforeAll(async () => {
  project = await MadeUpProject.create();
  elsewhere = await MadeUpProject.create();
  await project.writeSample('Samples/inside.wav');
  await mkdir(join(project.folder, 'Samples', 'a folder.wav'));
  await elsewhere.writeSample('outside.wav');
});
afterAll(async () => {
  await project.remove();
  await elsewhere.remove();
});
beforeEach(() => {
  asked.length = 0;
});

// A folder may have more than one name: on macOS the temporary folder is reached through a link, and on Windows
// it may be given in its short form (RUNNER~1), which only the system's own realpath turns into the long one.
const outsideOf = (folders: string[]): string[] => {
  const names = folders.flatMap((folder) => [folder, realpathSync(folder), realpathSync.native(folder)]);
  return asked.filter((path) => !names.some((folder) => path === folder || path.startsWith(folder + sep)));
};

describe('a sample reference', () => {
  const check = (reference: { type?: number; relative?: string; absolute?: string }, approved: string[] = []) =>
    new SampleChecker(project.folder, approved).check({ relativePathType: reference.type ?? 3, relativePath: reference.relative ?? null, absolutePath: reference.absolute ?? null });

  it('is found when the file is in the project folder', async () => {
    expect(await check({ relative: 'Samples/inside.wav' })).toBe('found');
    expect(await check({ type: 0, absolute: join(project.folder, 'Samples', 'inside.wav') })).toBe('found');
  });

  it('is found by its relative path when the absolute path is from another computer', async () => {
    expect(await check({ relative: 'Samples/inside.wav', absolute: 'Q:/an old place/Samples/inside.wav' })).toBe('found');
    expect(await check({ relative: 'Samples/inside.wav', absolute: '/Volumes/An Old Place/Samples/inside.wav' })).toBe('found');
  });

  it('is missing when it should be in the project folder and is not', async () => {
    expect(await check({ relative: 'Samples/gone.wav' })).toBe('missing');
    expect(await check({ relative: 'Samples/gone.wav', absolute: elsewhere.folder + '/outside.wav' })).toBe('missing');
  });

  it('is missing when the path is a folder, not a file', async () => {
    expect(await check({ relative: 'Samples/a folder.wav' })).toBe('missing');
  });

  it('is outside when a relative path climbs out of the project folder, and the disk is not asked', async () => {
    const climbing = `../${elsewhere.folder.split(sep).pop()}/outside.wav`;
    expect(await check({ relative: climbing })).toBe('outside');
    expect(await check({ relative: 'Samples/../../../../../../outside.wav' })).toBe('outside');
    expect(asked).toEqual([]);
  });

  it('is outside when the absolute path points elsewhere, though the file is there', async () => {
    expect(await check({ type: 0, absolute: join(elsewhere.folder, 'outside.wav') })).toBe('outside');
    expect(asked).toEqual([]);
  });

  it('is outside when it names another computer, and that computer is not contacted', async () => {
    expect(await check({ type: 0, absolute: '\\\\made-up-server.invalid\\share\\x.wav' })).toBe('outside');
    expect(await check({ type: 0, absolute: '//made-up-server.invalid/share/x.wav' })).toBe('outside');
    expect(await check({ relative: '//made-up-server.invalid/share/x.wav' })).toBe('outside');
    expect(await check({ relative: '\\\\made-up-server.invalid\\share\\x.wav' })).not.toBe('found');
    expect(outsideOf([project.folder])).toEqual([]);
  });

  it('is outside when the relative path starts somewhere the reader does not know', async () => {
    // Type 5 starts at a library or a pack. A file of the same name in the project is not that file.
    expect(await check({ type: 5, relative: 'Samples/inside.wav' })).toBe('outside');
    expect(asked).toEqual([]);
  });

  it('is found in a folder the caller approved', async () => {
    expect(await check({ type: 0, absolute: join(elsewhere.folder, 'outside.wav') }, [elsewhere.folder])).toBe('found');
    expect(await check({ type: 0, absolute: join(elsewhere.folder, 'gone.wav') }, [elsewhere.folder])).toBe('missing');
  });

  it('is outside when a link inside the project leads out of it', async () => {
    // A junction on Windows, a symbolic link elsewhere.
    await symlink(elsewhere.folder, join(project.folder, 'Samples', 'Linked'), 'junction');
    expect(await check({ relative: 'Samples/Linked/outside.wav' })).toBe('outside');
    expect(await check({ relative: 'Samples/Linked/outside.wav' }, [elsewhere.folder])).toBe('found');
  });

  it('has no usable path when it holds none', async () => {
    expect(await check({})).toBe('no-path');
    expect(await check({ type: 0, absolute: 'just a name.wav' })).toBe('no-path');
  });
});

describe('reading a Set', () => {
  it('asks the disk only about paths inside the project folder', async () => {
    const xml = liveSet({
      tracks: [track({
        arrangement: [
          audioClip({ sample: { type: 3, relative: 'Samples/inside.wav' } }),
          audioClip({ sample: { type: 3, relative: '../../outside.wav' } }),
          audioClip({ sample: { type: 0, absolute: join(elsewhere.folder, 'outside.wav') } }),
          audioClip({ sample: { type: 0, absolute: '\\\\made-up-server.invalid\\share\\x.wav' } }),
        ],
      })],
    });
    const file = await project.writeSet('made-up-references.als', xml);
    asked.length = 0;
    const summary = await readLiveSet(file);
    expect(summary.samples.map((s) => s.status)).toEqual(['found', 'outside', 'outside', 'outside']);
    expect(asked.length).toBeGreaterThan(0);
    expect(outsideOf([project.folder])).toEqual([]);
  });
});

describe('telling where a path lies', () => {
  it('compares whole folder names', () => {
    const folder = join(project.folder, 'Samples');
    expect(isInside(join(folder, 'a.wav'), folder)).toBe(true);
    expect(isInside(join(folder, '..more', 'a.wav'), folder)).toBe(true);
    expect(isInside(folder, folder)).toBe(true);
    expect(isInside(`${folder} 2${sep}a.wav`, folder)).toBe(false);
    expect(isInside(join(folder, '..', 'a.wav'), folder)).toBe(false);
  });

  it('takes the file name from a path with either kind of slash', () => {
    expect(fileName('Samples/Recorded/a.wav')).toBe('a.wav');
    expect(fileName('Q:\\made-up\\b.wav')).toBe('b.wav');
    expect(fileName('')).toBe('');
  });
});
