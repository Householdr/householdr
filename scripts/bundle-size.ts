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
  const sizes: { route: string; bytes: number }[] = [];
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
  return sizes.sort((a, b) => b.bytes - a.bytes || a.route.localeCompare(b.route));
}
