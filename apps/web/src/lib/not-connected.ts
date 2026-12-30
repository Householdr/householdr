import type { ManifestRoute } from '$app/manifest';

/**
 * The style and the logo of the page for when there is no connection, which `error.html` has too, and
 * the script that shows what the device itself keeps (ADR-0050 §4).
 */
const parts = ['/error.css', '/not-connected.js', '/logo.svg'];

/** The parameter of a link that only whoever gets it may open. */
const token = /\[(?:token|code)\]/;
const parameters = /\[[^\]]+\]/g;

/** The addresses of all the service worker keeps: that page in `language`, and its parts. */
export const keptFiles = (language: string) => [`/not-connected.${language}.html`, ...parts];

/**
 * Which kept file answers a request that finds no connection, if any (ADR-0019 §7, clarification).
 * Only opening one of the app's `routes` that is a page gets the page: never a form, a page's data,
 * a download, the API or a link with a token, for which the browser does what it always did.
 */
export function keptFor(routes: readonly ManifestRoute[], language: string) {
  const pages = routes
    .filter(({ id, page }) => page && !token.test(id))
    .map(({ id }) => new RegExp(`^${id.replaceAll(parameters, '[^/]+')}/?$`));
  const [page] = keptFiles(language);
  return ({ method, mode, url }: Pick<Request, 'method' | 'mode' | 'url'>) => {
    if (method !== 'GET') return undefined;
    const { pathname } = new URL(url);
    if (mode === 'navigate') return pages.some((path) => path.test(pathname)) ? page : undefined;
    return parts.find((part) => part === pathname);
  };
}
