import { defineConfig } from 'vite';

// The worker, and the operator's commands beside it, with everything they use bundled in, so their
// image needs no node_modules (ADR-0008 §13).
export default defineConfig({
  build: {
    ssr: true,
    outDir: 'build',
    target: 'node26',
    rolldownOptions: { input: ['src/index.ts', 'src/operator.ts'] },
  },
  ssr: { noExternal: true },
});
