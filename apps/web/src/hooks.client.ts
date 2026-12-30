import { page } from '$app/state';
import type { ClientInit } from '@sveltejs/kit/hooks';
import { keepOpenPage } from '#lib/keep-open-page.js';
import { baseLocale, isLocale, overwriteGetLocale } from './lib/paraglide/runtime.js';

/**
 * The page stays in the language the server wrote it in (ADR-0008 §6), which its `lang` says as it
 * starts: a browser that translates the page changes that later. And an open page that follows changes
 * stays when it loads again without a connection (ADR-0019 §7): SvelteKit loads its data with
 * `window.fetch` as it is then, so that it can be replaced.
 */
export const init: ClientInit = () => {
  const { lang } = document.documentElement;
  const language = isLocale(lang) ? lang : baseLocale;
  overwriteGetLocale(() => language);
  window.fetch = keepOpenPage(window.fetch.bind(window), () =>
    !page.error && page.data.flags['live-updates'] && page.data.live ? page.url : null,
  );
};
