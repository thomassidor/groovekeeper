// The files under a folder the user picked, for propose().
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The folder holds more files than were asked for. */
export class TooManyFiles extends Error {
  constructor(most: number) {
    super(`There are more than ${most} files in that folder.`);
  }
}

/**
 * Every file under `root`, as paths relative to it with forward slashes, in a steady order. Links are not followed:
 * what is listed is inside the folder. Folders deeper than `maxDepth` are left alone. With more than `most` files
 * it gives up with TooManyFiles: a folder that size is not a song.
 */
export function listFiles(root: string, maxDepth = 6, most = Infinity): string[] {
  const found: string[] = [];
  const walk = (folder: string, relative: string, depth: number): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (depth < maxDepth && !entry.name.startsWith('.')) walk(join(folder, entry.name), path, depth + 1);
      } else if (entry.isFile()) {
        if (found.length >= most) throw new TooManyFiles(most);
        found.push(path);
      }
    }
  };
  walk(root, '', 0);
  return found;
}
