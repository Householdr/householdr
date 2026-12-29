/** The event on the document when the open page tried to load again and found no connection. */
export const loadLost = 'householdr:load-lost';

/** The suffix of the address SvelteKit loads a page's data from. */
const dataSuffix = /\/__data\.json$/;
const lastSlash = /\/$/;

/** Which parts of a page's data SvelteKit asks for: a 0 or a 1 for each. */
const partsAsked = 'x-sveltekit-invalidated';

/** The address of the page that is shown. */
type Open = Pick<URL, 'href' | 'origin' | 'pathname' | 'search'>;

/** Which parts of the page at `open` are loaded again from `address`, or null when it is another's. */
function partsOf(open: Open, address: string) {
  if (!address.includes('/__data.json')) return null;
  const { origin, pathname, searchParams } = new URL(address, open.href);
  if (origin !== open.origin || !dataSuffix.test(pathname)) return null;
  const asked = new URLSearchParams(searchParams);
  for (const name of searchParams.keys()) if (name.startsWith('x-sveltekit-')) asked.delete(name);
  const same =
    pathname.replace(dataSuffix, '') === open.pathname.replace(lastSlash, '') &&
    asked.toString() === new URLSearchParams(open.search).toString();
  return same ? searchParams.get(partsAsked) : null;
}

/**
 * A `fetch` with which an open page stays as it is when it loads again and finds no connection
 * (ADR-0019 §7). SvelteKit would otherwise open the whole page anew, which without a connection takes
 * it away with what is on it. It gets the answer the server gives when no part of a page has to be
 * loaded, and `loadLost` tells the live updates to load the page later. `open` gives the address of
 * the page that is shown, or null when nothing would load it later. Going to another page, and every
 * other request, fails as before, and what the server answers goes through as it is.
 */
export function keepOpenPage(send: typeof fetch, open: () => Open | null): typeof fetch {
  return async (input, init) => {
    const shown = open();
    const parts = shown && typeof input === 'string' ? partsOf(shown, input) : null;
    if (parts === null) return send(input, init);
    try {
      const response = await send(input, init);
      // The answer can be cut short too, which SvelteKit would notice only once it reads it.
      await response.clone().arrayBuffer();
      return response;
    } catch {
      document.dispatchEvent(new Event(loadLost));
      const nodes = Array.from(parts, () => ({ type: 'skip' }));
      return new Response(`${JSON.stringify({ type: 'data', nodes })}\n`);
    }
  };
}
