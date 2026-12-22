import { defineConfig } from 'vite';

// The migrate service as one Node module with its dependencies bundled in, so its image needs no
// node_modules (ADR-0008 §13). It reads the migrations from ../migrations at run time.
export default defineConfig({
  build: { ssr: 'src/migrate-database.ts', outDir: 'build', target: 'node26' },
  ssr: { noExternal: true },
});
