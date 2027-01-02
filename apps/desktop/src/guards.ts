// What the main process holds the window and the system to, as far as it can be said without Electron: main.ts uses
// these, and the tests run them under Node.

// Commands that name a place on the disk. The page does not choose places: where a project, an audio file or an
// export is comes from a dialog of the system, asked for by the main process.
// (Measuring a file is reading it: the page would learn what any audio file on the computer holds, and whether a
// file is there at all. The sample folder is scanned by the main process, from the folder the user picked.)
const namesAPlace = new Set<string>(['project.create', 'project.open', 'asset.import', 'sample.measure']);
// A scan for plugins searches the system's usual folders. Other folders are a place on the disk too.
const placeIn: Record<string, string> = { 'render.export': 'path', 'plugin.scan': 'folders' };

/** Why a command is not taken from the window or the door, before the engine sees it. */
export type NotTaken = 'place' | 'not-a-command';

/**
 * Looks at a command for a place on the disk it would choose. A batch is looked into: what it carries is held to the
 * same as a command sent by itself, or "asset.import" with a path would go through inside one.
 * null: nothing in it chooses a place.
 */
export function notTaken(name: string, params: object): NotTaken | null {
  if (namesAPlace.has(name) || (Object.hasOwn(placeIn, name) && placeIn[name]! in params)) return 'place';
  if (name !== 'batch.apply') return null;
  const commands = (params as { commands?: unknown }).commands;
  // What is no list is the engine's to refuse
  if (!Array.isArray(commands)) return null;
  for (const one of commands as unknown[]) {
    // A name that is not plain text could read as one thing here and be sent as another
    if (typeof one !== 'object' || one === null || typeof (one as { command?: unknown }).command !== 'string') return 'not-a-command';
    const inner = (one as { params?: unknown }).params;
    const why = notTaken((one as { command: string }).command, typeof inner === 'object' && inner !== null ? inner : {});
    if (why) return why;
  }
  return null;
}

/** What is asked of the system's keychain (Electron's safeStorage) before a secret is given to it. */
export interface Keychain {
  isEncryptionAvailable(): boolean;
  /** On Linux: which store is behind it. */
  getSelectedStorageBackend?(): string;
}

/**
 * Whether the system keeps a secret so that only this user reads it back. On Linux without a keyring Electron still
 * says yes and encrypts with a password that is the same on every computer ("basic_text"): that keeps nothing, so
 * it counts as no.
 */
export function keepsSecrets(keychain: Keychain, platform: NodeJS.Platform = process.platform): boolean {
  if (!keychain.isEncryptionAvailable()) return false;
  return platform !== 'linux' || keychain.getSelectedStorageBackend?.() !== 'basic_text';
}
