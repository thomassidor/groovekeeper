// Checks whether the sample files a Set refers to exist. Nothing is opened or read.
//
// A reference is only checked when it lies inside the Set's project folder or a folder the
// caller approved. A reference that points anywhere else is reported as "outside" and the disk
// is never asked about it. That matters: on Windows, asking whether \\some-server\share\file
// exists would already contact that server.
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, posix, relative, resolve, sep, win32 } from 'node:path';
import { RELATIVE_TO_PROJECT } from './known.ts';
import type { SampleStatus } from './summary.ts';

export interface SampleReference {
  relativePathType: number | null;
  relativePath: string | null;
  absolutePath: string | null;
}

/** True when `path` is `folder` itself or lies below it. Compares the text of the two paths only. */
export function isInside(path: string, folder: string): boolean {
  const steps = relative(folder, path);
  return steps !== '..' && !steps.startsWith(`..${sep}`) && !isAbsolute(steps);
}

/** The file name at the end of a path written with either kind of slash. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? '';
}

export class SampleChecker {
  readonly #projectFolder: string;
  readonly #folders: string[];
  #realFolders: string[] | null = null;

  /** `projectFolder` and `approvedFolders` must be absolute. */
  constructor(projectFolder: string, approvedFolders: string[]) {
    this.#projectFolder = projectFolder;
    this.#folders = [projectFolder, ...approvedFolders];
  }

  /** The folders as the disk names them, with links followed. A folder that is not there is left out. */
  async #real(): Promise<string[]> {
    if (!this.#realFolders) {
      const found = await Promise.all(this.#folders.map((folder) => realpath(folder).catch(() => null)));
      this.#realFolders = found.filter((folder) => folder !== null);
    }
    return this.#realFolders;
  }

  async check(reference: SampleReference): Promise<SampleStatus> {
    return (await this.locate(reference)).status;
  }

  /** The same, with where the file is when it was found: its place on the disk, links followed. */
  async locate(reference: SampleReference): Promise<{ status: SampleStatus; path: string | null }> {
    const candidates: string[] = [];
    let elsewhere = false;
    if (reference.relativePath) {
      // Only a path that starts at the project folder is resolved. Other kinds start at Live's
      // library or a pack, and the reader does not know where those are.
      if (reference.relativePathType === RELATIVE_TO_PROJECT) candidates.push(resolve(this.#projectFolder, reference.relativePath));
      else elsewhere = true;
    }
    if (reference.absolutePath) {
      if (isAbsolute(reference.absolutePath)) candidates.push(resolve(reference.absolutePath));
      // An absolute path in another system's form, such as C:\ on macOS, can't be here.
      else if (win32.isAbsolute(reference.absolutePath) || posix.isAbsolute(reference.absolutePath)) elsewhere = true;
    }

    let missing = false;
    for (const candidate of candidates) {
      // First by the text of the path, so the disk is not touched for a path outside.
      if (!this.#folders.some((folder) => isInside(candidate, folder))) {
        elsewhere = true;
        continue;
      }
      let real: string;
      try {
        real = await realpath(candidate);
      } catch {
        missing = true;
        continue;
      }
      // Then by where it really is: a link inside the project may lead out of it.
      if (!(await this.#real()).some((folder) => isInside(real, folder))) {
        elsewhere = true;
        continue;
      }
      const entry = await stat(real).catch(() => null);
      if (entry?.isFile()) return { status: 'found', path: real };
      missing = true;
    }
    if (missing) return { status: 'missing', path: null };
    return { status: elsewhere ? 'outside' : 'no-path', path: null };
  }
}
