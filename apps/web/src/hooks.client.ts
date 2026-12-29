import { page } from '$app/state';
import type { ClientInit } from '@sveltejs/kit/hooks';
import { waitForConnection } from '#lib/wait-for-connection.js';
import { baseLocale, isLocale, overwriteGetLocale } from './lib/paraglide/runtime.js';

/**
 * The page stays in the language the server wrote it in, which its `lang` says (ADR-0008 §6). And an
 * open page stays when it loads again without a connection (ADR-0019 §7): SvelteKit loads its data with
 * `window.fetch` as it is then, so that it can be replaced.
 */
export const init: ClientInit = () => {
  overwriteGetLocale(() => {
    const { lang } = document.documentElement;
    return isLocale(lang) ? lang : baseLocale;
  });
  window.fetch = waitForConnection(window.fetch.bind(window), () => page.url);
};
