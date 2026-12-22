// Reports the JavaScript each route of the built web app loads first, and fails above the budget
// (ADR-0011 §7, UI-18). Run by Node directly after `pnpm build`, so the files it imports may import
// types only.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { budgetReport, changed, parseManifest, routeSizes } from './bundle-size.ts';

const build = 'apps/web/build';

const { manifest } = (await import(pathToFileURL(`${build}/server/manifest.js`).href)) as {
  manifest: unknown;
};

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

const { summary, errors } = budgetReport(routeSizes(parseManifest(manifest), nodeImports, size));

console.log(summary);
const runSummary = process.env.GITHUB_STEP_SUMMARY;
if (runSummary) appendFileSync(runSummary, `${summary}\n`);

for (const error of errors) console.error(`::error title=Bundle size::${error}`);
if (errors.length > 0) process.exitCode = 1;
