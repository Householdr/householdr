import { page } from '$app/state';
import { getLocale } from '#lib/paraglide/runtime.js';

/**
 * Registers our service worker, which shows push and the page for when there is no connection. Its
 * address names the language of the page it is registered from, so the page it keeps is in that one.
 * It also says whether tasks can be kept on the device (ADR-0050), which that page can't ask.
 * Another language replaces the worker once no page is open any more, and push goes on.
 */
export const registerServiceWorker = () =>
  navigator.serviceWorker.register(
    `/service-worker.js?language=${getLocale()}${page.data.flags['offline-tasks'] ? '&tasks' : ''}`,
    // The dev server serves it as a module; a build bundles it as a classic script.
    { type: import.meta.env.DEV ? 'module' : 'classic' },
  );
