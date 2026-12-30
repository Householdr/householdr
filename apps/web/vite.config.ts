import { readFileSync } from 'node:fs';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { markLanguage, perLanguage } from './per-language.ts';
import { writePseudoProject } from './pseudo-locale.ts';
import { contentSecurityPolicy } from './src/security.ts';

const pathSeparator = /[/\\]/;

export default defineConfig(({ mode }) => {
  // The dev server and the test build add the pseudo-locale, chosen by Paraglide's locale cookie
  // (ADR-0016 §5); a production build never has it (ADR-0009 §5, clarification).
  const production = mode === 'production';
  // The test build goes elsewhere, so it never takes the production build's place.
  const out = mode === 'test' ? 'build-test' : 'build';
  const project = production ? '../../project.inlang' : writePseudoProject('../..', '.pseudo');
  const { locales } = JSON.parse(readFileSync(`${project}/settings.json`, 'utf8')) as {
    locales: string[];
  };
  return {
    plugins: [
      // Styles from Tailwind, with the design tokens as CSS custom properties (ADR-0008 §5).
      tailwindcss(),
      // Messages compile into typed functions (ADR-0008 §6). The server says which language
      // each request is in, with Paraglide's cookie (hooks.server.ts).
      paraglideVitePlugin({
        project,
        outdir: './src/lib/paraglide',
        strategy: ['cookie', 'baseLocale'],
        // Real files, as the CLI writes, rather than Paraglide 3's virtual modules for Vite: the
        // end-to-end tests import formatting helpers that use messages, outside Vite.
        outputStructure: 'message-modules',
      }),
      markLanguage(),
      sveltekit({
        // Runes only, everywhere except in dependencies (CODE-7).
        compilerOptions: {
          runes: ({ filename }) =>
            filename.split(pathSeparator).includes('node_modules') ? undefined : true,
        },
        // A plain Node server keeps the container simple (ADR-0008 §4, §13), with a set of the
        // browser's scripts per language (ADR-0054).
        adapter: perLanguage(adapter({ out }), out, locales),
        // Root-relative addresses, as the app is served from the root of its origin: resolve() gives
        // /security rather than ../security on a household's page, and asset URLs, the build's
        // scripts and styles included, start with / as well.
        paths: { relative: false },
        // A nonce per request for SvelteKit's own scripts (ADR-0017 §4).
        csp: { mode: 'nonce', directives: contentSecurityPolicy },
        // The app registers our service worker itself (`registerServiceWorker`), as its address names
        // the page's language.
        serviceWorker: { register: false },
      }),
    ],
  };
});
