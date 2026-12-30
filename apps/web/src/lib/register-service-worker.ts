import { getLocale } from '#lib/paraglide/runtime.js';

/**
 * Registers our service worker, which shows push and the page for when there is no connection. Its
 * address names the language of the page it is registered from, so the page it keeps is in that one.
 * Another language replaces the worker once no page is open any more, and push goes on.
 */
export const registerServiceWorker = () =>
  navigator.serviceWorker.register(
    `/service-worker.js?language=${getLocale()}`,
    // The dev server serves it as a module; a build bundles it as a classic script.
    { type: import.meta.env.DEV ? 'module' : 'classic' },
  );
