import { defineConfig } from 'vitest/config';

// Only this repository's own tests: the engine's submodules bring test files of their own.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}', 'apps/*/test/**/*.test.{ts,tsx}'],
    // The window's page is built once for all the tests of the app
    globalSetup: ['apps/desktop/test/build-once.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
