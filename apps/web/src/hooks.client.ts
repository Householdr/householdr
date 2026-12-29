import { page } from '$app/state';
import type { ClientInit } from '@sveltejs/kit/hooks';
import { keepOpenPage } from '#lib/keep-open-page.js';
import { baseLocale, isLocale, overwriteGetLocale } from './lib/paraglide/runtime.js';

/**
 * The page stays in the language the server wrote it in, which its `lang` says (ADR-0008 §6). And an
 * open page that follows changes stays when it loads again without a connection (ADR-0019 §7): SvelteKit
 * loads its data with `window.fetch` as it is then, so that it can be replaced.
 */
export const init: ClientInit = () => {
  overwriteGetLocale(() => {
    const { lang } = document.documentElement;
    return isLocale(lang) ? lang : baseLocale;
  });
  window.fetch = keepOpenPage(window.fetch.bind(window), () =>
    !page.error && page.data.flags['live-updates'] && page.data.live ? page.url : null,
  );
};
