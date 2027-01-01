import { defineConfig } from 'vitest/config';

// Only this repository's own tests: the engine's submodules bring test files of their own.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}', 'apps/*/test/**/*.test.{ts,tsx}'],
    // The window's page is built once for all the tests of the app
    globalSetup: ['apps/desktop/test/build-once.ts'],
    // The windows a test opens (the app's, the gallery's, a plugin's) are put beyond the edge of the screen and
    // never come in front: somebody may be working at this computer. GK_WINDOWS_AWAY=0 shows them, to watch a test.
    env: { GK_WINDOWS_AWAY: process.env.GK_WINDOWS_AWAY ?? '1' },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
