// Reads the file in which the engine says which third-party plugins it is inside at each moment. A plugin that
// crashes takes the engine with it; this file is what is left to say which one it was. The engine writes it into its
// settings folder: see Marks in engine/src/host.cpp for the layout.
import { readFileSync } from 'node:fs';

/** The file's name in the engine's settings folder. */
export const pluginMarksFile = 'running-plugins.bin';

const header = 16;
const record = 32;

/**
 * The ids, in the project, of the plugins the engine was inside when it last wrote the file. Empty when there is no
 * such file or it is not one of these. To be read only after the engine has gone away by itself: while it runs, a
 * mark is set and taken back with every block of sound.
 */
export function readPluginMarks(file: string): string[] {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    return [];
  }
  if (bytes.length < header || bytes.toString('latin1', 0, 8) !== 'GKMARKS1') return [];

  const ids: string[] = [];
  for (let at = header; at + record <= bytes.length; at += record) {
    if (bytes[at] === 0 && bytes[at + 1] === 0) continue;
    const end = bytes.indexOf(0, at + 2);
    const id = bytes.toString('latin1', at + 2, end < 0 || end > at + record ? at + record : end);
    if (/^[A-Za-z0-9_]{1,29}$/.test(id)) ids.push(id);
  }
  return ids;
}
