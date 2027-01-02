// The file a project is opened by from the system's file manager. A project is a folder, and a folder can't be
// given to an app by a double-click: so the app leaves one small file in it, with an ending of its own, which the
// system knows to open with Groovekeeper. The file holds nothing of the project. It says which folder it lies in,
// by lying there: copied or moved with the folder, it still opens that folder.
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const projectFileEnding = '.groovekeeper';

const isProjectFolder = (folder: string): boolean => existsSync(join(folder, 'project.json'));

/**
 * The project folder that the words the app was started with name: a project's file, or a project's folder. The
 * last of them that does. null: none of them names a project (they are the app's own switches, or nothing).
 */
export function folderFromArgs(args: readonly string[], cwd = process.cwd()): string | null {
  for (const arg of [...args].reverse()) {
    if (!arg || arg.startsWith('-')) continue;
    const path = resolve(cwd, arg);
    try {
      const is = statSync(path);
      if (is.isFile() && path.toLowerCase().endsWith(projectFileEnding) && isProjectFolder(dirname(path))) return dirname(path);
      if (is.isDirectory() && isProjectFolder(path)) return path;
    } catch {
      // Not a place on the disk: one of the app's own words
    }
  }
  return null;
}

/** A name as a file can have it on every system: without the signs a path is made of, and not too long. */
const fileName = (name: string): string =>
  Array.from(name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, ''))
    .slice(0, 80)
    .join('') || 'Project';

/**
 * Leaves the project's file in its folder, named after the project, unless one is there. A folder that can't be
 * written to has none: the project is opened from inside the app as before. Returns the file, or null.
 */
export function leaveProjectFile(folder: string, name: string): string | null {
  try {
    const there = readdirSync(folder).find((one) => one.toLowerCase().endsWith(projectFileEnding));
    if (there) return join(folder, there);
    const file = join(folder, `${fileName(name)}${projectFileEnding}`);
    writeFileSync(file, 'This file opens the Groovekeeper project in this folder. It holds nothing of the project: keep it with the folder.\n', { flag: 'wx' });
    return file;
  } catch {
    return null;
  }
}
