import { describe, expect, it } from 'vitest';
import {
  budget,
  budgetReport,
  heaviest,
  parseManifest,
  routeSizes,
  type BuildManifest,
} from './bundle-size';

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

describe('heaviest (ADR-0054 §4)', () => {
  it('gives each route its size in the language with the most, heaviest route first', () => {
    const sizes: Record<string, { route: string; bytes: number }[]> = {
      en: [
        { route: '/plan', bytes: 90 },
        { route: '/', bytes: 50 },
      ],
      nl: [
        { route: '/plan', bytes: 80 },
        { route: '/', bytes: 95 },
      ],
    };
    expect(heaviest(['en', 'nl'], (language) => sizes[language] ?? [])).toEqual([
      { route: '/', language: 'nl', bytes: 95 },
      { route: '/plan', language: 'en', bytes: 90 },
    ]);
  });
});

describe('parseManifest', () => {
  it('reads a manifest with a client entry, pages and endpoints', () => {
    expect(parseManifest(structuredClone(manifest))).toEqual(manifest);
  });

  it('fails when a route has a page SvelteKit no longer describes with layouts and a leaf', () => {
    const renamed = {
      ...manifest,
      routes: [{ id: '/', page: { layouts: [0], node: 2 } }],
    };
    expect(() => parseManifest(renamed)).toThrow(/Route \/ has neither/);
  });

  it('fails when a route has no page at all, rather than counting it as an endpoint', () => {
    const missing = { ...manifest, routes: [{ id: '/', nodes: [0, 2] }] };
    expect(() => parseManifest(missing)).toThrow(/Route \/ has neither/);
  });

  it('fails when there is no client entry or no routes', () => {
    expect(() => parseManifest({ routes: manifest.routes })).toThrow(/no client entry/);
    expect(() => parseManifest({ client: manifest.client })).toThrow(/no routes/);
    expect(() => parseManifest(undefined)).toThrow(/no client entry/);
  });

  it('fails when no route is a page, as nothing would be measured', () => {
    const endpoints = { ...manifest, routes: [{ id: '/health', page: null }] };
    expect(() => parseManifest(endpoints)).toThrow(/no pages/);
  });
});

describe('budgetReport (UI-18)', () => {
  it('passes a route below the budget and one at it', () => {
    const { errors } = budgetReport([
      { route: '/at', language: 'en', bytes: budget },
      { route: '/below', language: 'en', bytes: budget - 1 },
    ]);
    expect(errors).toEqual([]);
  });

  it('fails a route one byte over the budget, saying by how much in exact bytes', () => {
    const { summary, errors } = budgetReport([
      { route: '/over', language: 'nl', bytes: budget + 1 },
      { route: '/', language: 'en', bytes: 40_200 },
    ]);
    expect(errors).toEqual([
      '/over in nl loads 100,001 bytes of JavaScript first, 1 byte over the budget of 100,000 bytes (UI-18).',
    ]);
    expect(summary).toContain('| `/over` | nl | 100,001 bytes | 100% ❌ |');
    expect(summary).toContain('| `/` | en | 40,200 bytes | 40% |');
  });
});
