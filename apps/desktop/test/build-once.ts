// Builds the window's page once, before any test file runs. Each test of the app used to build it for itself; the
// files run side by side, a build empties the folder first, and an app that was started at that moment found no
// page and never opened its window.
import { join } from 'node:path';
import { build } from 'vite';
import { engineProgram } from '../../../packages/protocol/test/find-engine.ts';

export default async function setup(): Promise<void> {
  // Without an engine no test starts the app
  if (!engineProgram) return;
  await build({ configFile: join(import.meta.dirname, '..', 'vite.config.ts') });
}
