import { defineConfig } from 'vitest/config';

// Only this repository's own tests: the engine's submodules bring test files of their own.
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
