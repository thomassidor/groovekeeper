// Builds the window's page into dist/window, which the main process loads as a file.
import react from '@vitejs/plugin-react';
import { join } from 'node:path';
import { defineConfig } from 'vite';

const here = import.meta.dirname;

export default defineConfig({
  root: join(here, 'src', 'window'),
  // The page is opened as a file, so everything it loads is named from where it is
  base: './',
  plugins: [react()],
  build: {
    outDir: join(here, 'dist', 'window'),
    emptyOutDir: true,
    // Fonts stay files of their own: the page's content security policy allows no data: addresses for them
    assetsInlineLimit: 0,
    sourcemap: true,
    target: 'chrome140',
  },
  logLevel: 'warn',
});
