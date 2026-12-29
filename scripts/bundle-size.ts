/** What the built web app's server manifest (`build/server/manifest.js`) says about its routes. */
export interface BuildManifest {
  /** SvelteKit's client entry, which every page loads. */
  client: { imports: readonly string[] };
  routes: readonly {
    id: string;
    /** The nodes of a page: its layouts, outermost first, and the page itself. Null for an endpoint. */
    page: { layouts: readonly (number | undefined)[]; leaf: number } | null;
  }[];
}

/**
 * The most JavaScript a route may load first, in bytes, compressed with brotli as browsers download
 * it (ADR-0011 §7, clarification; UI-18).
 */
export const budget = 100_000;

/** Ends every error about build output this check can't read. */
export const changed =
  "SvelteKit's build output has changed: update scripts/bundle-size.ts and check-bundle-size.ts.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');
const isLayouts = (value: unknown): value is (number | undefined)[] =>
  Array.isArray(value) && value.every((item) => item === undefined || typeof item === 'number');

/**
 * The server manifest, checked to have the shape this check reads. Anything else fails loudly, so
 * a change in SvelteKit can't make the check pass without measuring (CODE-3).
 */
export function parseManifest(value: unknown): BuildManifest {
  if (!isRecord(value) || !isRecord(value.client) || !isStrings(value.client.imports)) {
    throw new Error(`The server manifest has no client entry. ${changed}`);
  }
  if (!Array.isArray(value.routes))
    throw new Error(`The server manifest has no routes. ${changed}`);
  const routes = value.routes.map((route: unknown) => {
    if (!isRecord(route) || typeof route.id !== 'string') {
      throw new Error(`The server manifest has a route without an id. ${changed}`);
    }
    const { id, page } = route;
    if (page === null) return { id, page };
    if (!isRecord(page) || !isLayouts(page.layouts) || typeof page.leaf !== 'number') {
      throw new Error(
        `Route ${id} has neither a page with layouts and a leaf nor null. ${changed}`,
      );
    }
    return { id, page: { layouts: page.layouts, leaf: page.leaf } };
  });
  if (!routes.some((route) => route.page)) {
    throw new Error(`The server manifest lists no pages. ${changed}`);
  }
  return { client: { imports: value.client.imports }, routes };
}

interface Size {
  route: string;
  bytes: number;
}
const heaviestFirst = (a: Size, b: Size) => b.bytes - a.bytes || a.route.localeCompare(b.route);

/**
 * The JavaScript each page loads first: the client entry and the scripts its layouts and page
 * preload, as `nodeImports` lists them, each file counted once at its compressed `size`. Heaviest
 * first; endpoints load none.
 */
export function routeSizes(
  manifest: BuildManifest,
  nodeImports: (node: number) => readonly string[],
  size: (file: string) => number,
) {
  const sizes: Size[] = [];
  for (const { id, page } of manifest.routes) {
    if (!page) continue;
    const files = new Set(manifest.client.imports);
    for (const node of [...page.layouts, page.leaf]) {
      if (node !== undefined) for (const file of nodeImports(node)) files.add(file);
    }
    let bytes = 0;
    for (const file of files) bytes += size(file);
    sizes.push({ route: id, bytes });
  }
  return sizes.sort(heaviestFirst);
}

/** What a route loads first in the language that has the most of it. */
export interface RouteSize extends Size {
  language: string;
}

/**
 * For each route, its size in the language with the heaviest scripts, as each reader downloads only
 * their own (ADR-0054 §4). Heaviest route first.
 */
export function heaviest(
  languages: readonly string[],
  sizesIn: (language: string) => readonly Size[],
): RouteSize[] {
  const most = new Map<string, RouteSize>();
  for (const language of languages) {
    for (const size of sizesIn(language)) {
      if (size.bytes > (most.get(size.route)?.bytes ?? -1)) {
        most.set(size.route, { ...size, language });
      }
    }
  }
  return [...most.values()].sort(heaviestFirst);
}

const bytes = (count: number) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'byte' : 'bytes'}`;

/**
 * The table for the run summary, and an error for each route over the budget. A route at the budget
 * is within it.
 */
export function budgetReport(sizes: readonly RouteSize[]) {
  const over = sizes.filter((size) => size.bytes > budget);
  const summary = [
    `### JavaScript on first load, per route (brotli, in the heaviest language; budget ${bytes(budget)})`,
    '',
    '| Route | Heaviest in | Size | Of budget |',
    '|---|---|--:|--:|',
    ...sizes.map(
      (size) =>
        `| \`${size.route}\` | ${size.language} | ${bytes(size.bytes)} | ${String(Math.round((size.bytes / budget) * 100))}%${over.includes(size) ? ' ❌' : ''} |`,
    ),
  ].join('\n');
  const errors = over.map(
    (size) =>
      `${size.route} in ${size.language} loads ${bytes(size.bytes)} of JavaScript first, ${bytes(size.bytes - budget)} over the budget of ${bytes(budget)} (UI-18).`,
  );
  return { summary, errors };
}
