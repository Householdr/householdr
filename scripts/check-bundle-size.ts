// Reports the JavaScript each route of the built web app loads first, and fails above the budget
// in any language (ADR-0011 §7, ADR-0054 §4, UI-18). Run by Node directly after `pnpm build`, so the files it imports may import
// types only.
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { codeInLanguage } from '../apps/web/src/language-scripts.ts';
import { budgetReport, changed, heaviest, parseManifest, routeSizes } from './bundle-size.ts';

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

/** A page's own language's copy of a script, which the browser loads. */
const scriptIn = (language: string, file: string) => {
  const own = codeInLanguage(language, `"/${file}`).slice(2);
  if (own === file) throw new Error(`${file} has no copy per language. ${changed}`);
  return own;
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

const { locales } = JSON.parse(readFileSync('project.inlang/settings.json', 'utf8')) as {
  locales: string[];
};
const built = parseManifest(manifest);
const { summary, errors } = budgetReport(
  heaviest(locales, (language) =>
    routeSizes(built, nodeImports, (file) => size(scriptIn(language, file))),
  ),
);

console.log(summary);
const runSummary = process.env.GITHUB_STEP_SUMMARY;
if (runSummary) appendFileSync(runSummary, `${summary}\n`);

for (const error of errors) console.error(`::error title=Bundle size::${error}`);
if (errors.length > 0) process.exitCode = 1;
