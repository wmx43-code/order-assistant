import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  main: {
    build: {
      outDir: resolve(rootDir, 'out/main'),
      externalizeDeps: {
        include: ['electron', 'sharp'],
      },
      rollupOptions: {
        input: {
          index: resolve(rootDir, 'app/main/index.mjs'),
          'scoped-mcp': resolve(rootDir, 'app/main/agent/scoped-mcp.mjs'),
        },
        output: {
          format: 'es',
          entryFileNames: '[name].mjs',
          chunkFileNames: 'chunks/[name]-[hash].mjs',
        },
      },
    },
  },
  preload: {
    build: {
      outDir: resolve(rootDir, 'out/preload'),
      externalizeDeps: {
        include: ['electron'],
      },
      rollupOptions: {
        input: {
          index: resolve(rootDir, 'app/preload.cjs'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(rootDir, 'app/renderer-orca'),
    base: './',
    server: {
      hmr: false,
    },
    resolve: {
      alias: {
        '@': resolve(rootDir, 'app/renderer-orca/src'),
      },
    },
    plugins: [react(), tailwindcss()],
    build: {
      outDir: resolve(rootDir, 'out/renderer'),
      emptyOutDir: true,
      target: 'es2022',
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: resolve(rootDir, 'app/renderer-orca/index.html'),
      },
    },
  },
});
