// Where the app's own files are. Run from the repository, they are where they are written or built. In an installed
// app the main process is one file with the others around it: scripts/package.mjs builds that, and says so by
// setting __GK_BUNDLED__ in the file it builds.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

declare const __GK_BUNDLED__: boolean | undefined;

/** true in an installed app, false when run from the repository. */
export const bundled = typeof __GK_BUNDLED__ !== 'undefined';

const here = import.meta.dirname;
// Bundled, this is agent/src/main.js in the app's folder (scripts/package.mjs says why there)
const appFolder = bundled ? resolve(here, '..', '..') : null;

/** The window's page: in the repository as "npm run build" in apps/desktop leaves it. */
export const pageFile = appFolder ? join(appFolder, 'window', 'index.html') : join(here, '..', 'dist', 'window', 'index.html');

/** What the window's page is given of the main process. */
export const preloadFile = appFolder ? join(appFolder, 'preload.cjs') : join(here, 'window', 'preload.cjs');

/**
 * The engine program. Installed, it is the one that came with the app, beside it, and no other: nothing in the
 * environment puts another in its place. In the repository: GK_ENGINE, or where CMake puts it.
 */
export function findEngine(): string | null {
  const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
  if (bundled) {
    const installed = join(process.resourcesPath, 'engine', name);
    return existsSync(installed) ? installed : null;
  }
  const root = resolve(here, '../../..');
  const places = [process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`, `engine/build/Debug/${name}`];
  for (const place of places) {
    if (!place) continue;
    const full = resolve(root, place);
    if (existsSync(full)) return full;
  }
  return null;
}

/** What to say when the engine program is not there. */
export const noEngineMessage = bundled ? 'The engine program is missing from this installation. Install Groovekeeper again.' : 'The engine program was not found. Build it first.';
