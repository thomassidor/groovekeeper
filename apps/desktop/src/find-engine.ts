// Where the engine program is. M2 runs from the repository: GK_ENGINE, or where CMake puts it. Packaging is later.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function findEngine(): string | null {
  const root = resolve(import.meta.dirname, '../../..');
  const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
  const places = [process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`, `engine/build/Debug/${name}`];
  for (const place of places) {
    if (!place) continue;
    const full = resolve(root, place);
    if (existsSync(full)) return full;
  }
  return null;
}
