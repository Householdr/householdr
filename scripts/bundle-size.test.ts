import { describe, expect, it } from 'vitest';
import { routeSizes, type BuildManifest } from './bundle-size';

const manifest: BuildManifest = {
  client: { imports: ['entry/start.js', 'chunks/svelte.js'] },
  routes: [
    { id: '/', page: { layouts: [0], leaf: 2 } },
    { id: '/health', page: null },
    { id: '/households/[household]/plan', page: { layouts: [0, undefined, 3], leaf: 4 } },
  ],
};
const imports: Record<number, string[]> = {
  0: ['nodes/0.js', 'chunks/svelte.js'],
  2: ['nodes/2.js'],
  3: ['nodes/3.js', 'chunks/ui.js'],
  4: ['nodes/4.js', 'chunks/ui.js', 'chunks/svelte.js'],
};
const sizes: Record<string, number> = {
  'entry/start.js': 10,
  'chunks/svelte.js': 100,
  'chunks/ui.js': 1000,
  'nodes/0.js': 1,
  'nodes/2.js': 2,
  'nodes/3.js': 3,
  'nodes/4.js': 4,
};
const nodeImports = (node: number) => imports[node] ?? [];
const size = (file: string) => sizes[file] ?? Number.NaN;

describe('routeSizes (ADR-0011 §7, clarification)', () => {
  it("counts the client entry and each layout's and page's scripts once, heaviest route first", () => {
    expect(routeSizes(manifest, nodeImports, size)).toEqual([
      { route: '/households/[household]/plan', bytes: 10 + 100 + 1 + 3 + 1000 + 4 },
      { route: '/', bytes: 10 + 100 + 1 + 2 },
    ]);
  });

  it('leaves out endpoints, which load no JavaScript', () => {
    const routes = routeSizes(manifest, nodeImports, size).map((r) => r.route);
    expect(routes).not.toContain('/health');
  });
});
