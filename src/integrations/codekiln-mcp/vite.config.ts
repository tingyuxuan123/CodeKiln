import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: resolve(import.meta.dirname, 'main.ts'),
    target: 'node22',
    outDir: 'temp/codekiln-mcp',
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: 'bridge.mjs' } },
  },
});
