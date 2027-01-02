// The file a project is opened by: which folder the app's starting words name, and the file that is left there.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { folderFromArgs, leaveProjectFile, projectFileEnding } from '../src/project-file.ts';

describe('the file a project is opened by', () => {
  let scratch: string;
  let song: string;

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-project-file-'));
    song = join(scratch, 'Song one');
    mkdirSync(song);
    writeFileSync(join(song, 'project.json'), '{}');
    mkdirSync(join(scratch, 'Not a project'));
    writeFileSync(join(scratch, 'Not a project', `Stray${projectFileEnding}`), '');
  });

  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test('it is left once, named after the project, with no sign in its name that a path is made of', () => {
    const file = leaveProjectFile(song, 'Song: one / two?');
    expect(file).toBe(join(song, `Song one two${projectFileEnding}`));
    expect(readFileSync(file!, 'utf8')).toContain('opens the Groovekeeper project in this folder');
    // A second time, and under another name of the project: the one that is there stays, and no second one is made
    expect(leaveProjectFile(song, 'Renamed')).toBe(file);
    expect(readdirSync(song).filter((one) => one.endsWith(projectFileEnding))).toHaveLength(1);
    // A folder that is not there gets none, and nothing is thrown
    expect(leaveProjectFile(join(scratch, 'nowhere'), 'x')).toBeNull();
    // A name of nothing but such signs still gives a file
    const other = join(scratch, 'Other');
    mkdirSync(other);
    expect(leaveProjectFile(other, '???')).toBe(join(other, `Project${projectFileEnding}`));
  });

  test('the words the app is started with name a project by its file or by its folder, and nothing else does', () => {
    const file = join(song, `Song one two${projectFileEnding}`);
    expect(folderFromArgs(['apps/desktop', file], scratch)).toBe(song);
    expect(folderFromArgs([song], scratch)).toBe(song);
    expect(folderFromArgs(['Song one'], scratch)).toBe(song);
    // The app's own switches, a file that is not there, a file of the ending in a folder that is no project
    expect(folderFromArgs(['--inspect', '--user-data-dir=x'], scratch)).toBeNull();
    expect(folderFromArgs([join(scratch, `gone${projectFileEnding}`)], scratch)).toBeNull();
    expect(folderFromArgs([join(scratch, 'Not a project', `Stray${projectFileEnding}`)], scratch)).toBeNull();
    expect(folderFromArgs([join(scratch, 'Not a project')], scratch)).toBeNull();
    expect(folderFromArgs([], scratch)).toBeNull();
    // Of several, the last that names a project
    expect(folderFromArgs([song, '--flag', join(scratch, 'Not a project')], scratch)).toBe(song);
  });
});
