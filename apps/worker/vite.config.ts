import { defineConfig } from 'vite';

// The worker as one Node module with everything it uses bundled in, so its image needs no
// node_modules (ADR-0008 §13).
export default defineConfig({
  build: { ssr: 'src/index.ts', outDir: 'build', target: 'node26' },
  ssr: { noExternal: true },
});
