// Reports the JavaScript each route of the built web app loads first, and fails above the budget
// (ADR-0011 §7, UI-18). Run by Node directly after `pnpm build`, so the files it imports may import
// types only.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { budget, routeSizes, type BuildManifest } from './bundle-size.ts';

const build = 'apps/web/build';
const changed = "SvelteKit's build output has changed: update scripts/check-bundle-size.ts.";

const { manifest } = (await import(pathToFileURL(`${build}/server/manifest.js`).href)) as {
  manifest: Partial<BuildManifest> | undefined;
};
if (!Array.isArray(manifest?.client?.imports) || !Array.isArray(manifest.routes)) {
  throw new Error(`${build}/server/manifest.js has no client entry or routes. ${changed}`);
}

// What SvelteKit preloads for a layout or page, written into its server node.
const importsLine = /^export const imports = (\[.*\]);$/m;
const nodeImports = (node: number): string[] => {
  const file = `${build}/server/nodes/${String(node)}.js`;
  const imports = importsLine.exec(readFileSync(file, 'utf8'))?.[1];
  if (!imports) throw new Error(`${file} lists no imports. ${changed}`);
  return JSON.parse(imports) as string[];
};

// Brotli at its highest quality, as the build precompresses; most files are shared by many routes.
const compressed = new Map<string, number>();
const size = (file: string) => {
  let bytes = compressed.get(file);
  if (bytes === undefined) {
    bytes = brotliCompressSync(readFileSync(`${build}/client/${file}`)).length;
    compressed.set(file, bytes);
  }
  return bytes;
};

const sizes = routeSizes(manifest as BuildManifest, nodeImports, size);
const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
const report = [
  `### JavaScript on first load, per route (brotli; budget ${kB(budget)})`,
  '',
  '| Route | Size | Of budget |',
  '|---|--:|--:|',
  ...sizes.map(
    (s) =>
      `| \`${s.route}\` | ${kB(s.bytes)} | ${String(Math.round((s.bytes / budget) * 100))}%${s.bytes > budget ? ' ❌' : ''} |`,
  ),
].join('\n');

console.log(report);
const summary = process.env.GITHUB_STEP_SUMMARY;
if (summary) appendFileSync(summary, `${report}\n`);

const over = sizes.filter((s) => s.bytes > budget);
for (const s of over) {
  console.error(
    `::error title=Bundle size::${s.route} loads ${kB(s.bytes)} of JavaScript first, over the budget of ${kB(budget)} (UI-18).`,
  );
}
if (over.length > 0) process.exitCode = 1;
