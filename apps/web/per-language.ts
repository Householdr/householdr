import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Adapter } from '@sveltejs/kit';
import { minifySync, type Plugin } from 'vite';
import { codeInLanguage, scriptsFolder } from './src/language-scripts.ts';

// A set of the browser's scripts per language, so that readers download only their own (ADR-0054).
// It leans on how Paraglide's messages pick their language and on the addresses SvelteKit writes in a
// page, which neither promises: the build stops when one of them changes.

/** Stands in the browser's scripts for the language, until `perLanguage` fills it in. */
const marker = 'globalThis.__HOUSEHOLDR_LANGUAGE__';
const picks = 'const locale = experimentalStaticLocale ?? options.locale ?? getLocale()';

/**
 * A message as Paraglide compiled it, picking its language by the marker if that is filled in. The
 * marker goes before the `locale` a message may be given, or the other texts could still be reached:
 * so in the browser a message is always in the page's language, whatever it is given.
 */
export function marked(code: string, file: string) {
  if (!code.includes(picks)) {
    throw new Error(`${file} no longer picks its language as apps/web/per-language.ts expects.`);
  }
  return code.replaceAll(picks, `const locale = ${marker} ?? options.locale ?? getLocale()`);
}

const messageFile = /\/src\/lib\/paraglide\/messages\/[^_/][^/]*\.js$/;

/** The browsers the build is for, as Vite resolved them: `markLanguage` hears it, before any adapter. */
let browsers: string[] | undefined;

/** Marks where each message in the browser's scripts picks its language. */
export const markLanguage = (): Plugin => ({
  name: 'householdr:mark-language',
  apply: 'build',
  applyToEnvironment: ({ name }) => name === 'client',
  configResolved({ build: { target } }) {
    if (target) browsers = [target].flat();
  },
  transform: {
    // The messages themselves, not the index that exports them all.
    filter: { id: messageFile },
    handler: (code, id) => ({ code: marked(code, id), map: null }),
  },
});

const sharedScript = /\/immutable\/(?:entry|nodes|chunks)\//;

/**
 * A built script in `language` alone: the marker filled in, the texts nothing can reach any more
 * removed, and the scripts it asks for from the same folder. It is written for the browsers of the
 * `target`, as the minifier would otherwise use the newest syntax.
 */
export function inOneLanguage(file: string, code: string, language: string, target: string[]) {
  const filled = codeInLanguage(language, code.replaceAll(marker, JSON.stringify(language)));
  if (sharedScript.test(filled)) {
    throw new Error(`${file} asks for a script in every language.`);
  }
  const { code: small, errors } = minifySync(file, filled, { module: true, compress: { target } });
  if (errors.length > 0) throw new Error(`${file} in ${language}: ${JSON.stringify(errors)}`);
  return small;
}

const scriptAddress = /[^"'<>\s]*\/immutable\/[^"'<>\s]*\.js/g;

/**
 * Stops the build unless every script that `page` asks for, a page of the built server in one of
 * the `languages`, is in the folder of each of them under `client`.
 */
export function checkPage(page: string, client: string, languages: readonly string[]) {
  const asked = page.match(scriptAddress) ?? [];
  const folders = languages.map((language) => `/_app/immutable/${scriptsFolder(language)}/`);
  const own = folders.find((folder) => asked[0]?.startsWith(folder));
  if (!own) {
    throw new Error(`A page asks for no scripts of one language: ${asked[0] ?? 'none found'}`);
  }
  for (const address of asked) {
    for (const folder of folders) {
      const file = address.replace(own, folder);
      if (!file.startsWith(folder) || !existsSync(join(client, file))) {
        throw new Error(`A page asks for a script that is not in ${folder}: ${address}`);
      }
    }
  }
}

/**
 * Writes the scripts of each of the `languages` beside the ones with all, under `client`. The service
 * worker isn't among them: it has no messages, and stays one file with one address.
 */
export function writeScripts(client: string, languages: readonly string[], target: string[]) {
  const root = join(client, '_app/immutable');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' });
  const scripts = files
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, code: readFileSync(join(root, file), 'utf8') }));
  if (!scripts.some(({ code }) => code.includes(marker))) {
    throw new Error('No script has a message whose language can be filled in.');
  }
  for (const language of languages) {
    for (const { file, code } of scripts) {
      const to = join(root, scriptsFolder(language), file);
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, inOneLanguage(file, code, language, target));
    }
  }
}

/**
 * Asks the built server for a page, and says what a browser would read. Which page doesn't matter:
 * the error page, too, asks for scripts.
 */
const asking = `
import { createServer } from 'node:http';
import { handler } from './handler.js';
const server = createServer(handler).listen(0, '127.0.0.1', async () => {
  const page = await fetch('http://127.0.0.1:' + server.address().port + '/how-it-works');
  process.stdout.write((page.headers.get('link') ?? '') + (await page.text()), () => process.exit());
});`;

/**
 * Settings a server can ask for before it starts. They lead nowhere: a page for whoever isn't signed in
 * needs no database, and the secret is made anew for each check.
 */
const settings = () => ({
  DATABASE_URL: 'postgres://localhost:1/none',
  ORIGIN: 'http://localhost',
  SESSION_SECRET: randomBytes(32).toString('hex'),
});

/** A page as the server built in `out` makes it, with those settings, and its preloads. */
const builtPage = (out: string) =>
  execFileSync(process.execPath, ['--input-type=module', '--eval', asking], {
    cwd: out,
    env: { NODE_ENV: 'production', ...settings() },
    encoding: 'utf8',
    timeout: 60_000,
  });

/**
 * `adapter`, which builds the server in `out`, with the scripts of each of the `languages` in what
 * it takes over from the build.
 */
export const perLanguage = (
  adapter: Adapter,
  out: string,
  languages: readonly string[],
): Adapter => ({
  ...adapter,
  async adapt(builder) {
    if (!browsers) throw new Error('The build names no browsers it is for.');
    writeScripts(builder.getClientDirectory(), languages, browsers);
    await adapter.adapt(builder);
    checkPage(builtPage(out), join(out, 'client'), languages);
  },
});
