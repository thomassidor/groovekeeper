import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The gallery of components as a page of its own files, to open in a browser or in the tests.
export default defineConfig({
  root: import.meta.dirname,
  base: './',
  plugins: [react()],
  logLevel: 'warn',
  build: {
    outDir: '../dist/gallery',
    emptyOutDir: true,
    // No file is put into the page as a data: address, which the page's own rules would refuse
    assetsInlineLimit: 0,
  },
});
