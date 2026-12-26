import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { cspPlugin } from './vite.shared';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin({
        exclude: ['@canvas/canvas-core', '@canvas/prompt-packs']
      })
    ],
    build: {
      rollupOptions: {
        input: { index: `${root}src/main/index.ts` }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: `${root}src/preload/index.ts` }
      }
    }
  },
  renderer: {
    root: `${root}src/renderer`,
    plugins: [react(), tailwindcss(), cspPlugin()],
    build: {
      rollupOptions: {
        input: { index: `${root}src/renderer/index.html` }
      }
    }
  }
});
