/** How soon to ask again when the browser thinks there is a connection, in milliseconds. */
const askAgain = 5000;

/** The suffix of the address SvelteKit loads a page's data from. */
const dataSuffix = /\/__data\.json$/;
const lastSlash = /\/$/;

/** Waits until it is worth asking again: when the browser says so, or a while if it says so already. */
const worthAsking = () =>
  new Promise<void>((resolve) => {
    if (navigator.onLine) setTimeout(resolve, askAgain);
    else
      addEventListener(
        'online',
        () => {
          resolve();
        },
        { once: true },
      );
  });

/** The address of the page that is shown. */
type Open = Pick<URL, 'href' | 'origin' | 'pathname' | 'search'>;

/** Whether `address` is where the data of the page at `open` is loaded from, to load it again. */
function isDataOf(open: Open, address: string) {
  if (!address.includes('/__data.json')) return false;
  const { origin, pathname, searchParams } = new URL(address, open.href);
  if (origin !== open.origin || !dataSuffix.test(pathname)) return false;
  const asked = new URLSearchParams(searchParams);
  for (const name of searchParams.keys()) if (name.startsWith('x-sveltekit-')) asked.delete(name);
  return (
    pathname.replace(dataSuffix, '') === open.pathname.replace(lastSlash, '') &&
    asked.toString() === new URLSearchParams(open.search).toString()
  );
}

/**
 * A `fetch` with which an open page stays as it is when it loads again and finds no connection: that
 * request waits, and is sent again once there is one (ADR-0019 §7). SvelteKit would otherwise open the
 * whole page anew, which without a connection takes it away with what is on it. `open` gives the
 * address of the page that is shown; going to another one, and every other request, fails as before.
 * Once the reader went to another page, what still waited gets no answer: a failure would take them back.
 */
export function waitForConnection(send: typeof fetch, open: () => Open): typeof fetch {
  return async (input, init) => {
    if (typeof input !== 'string' || !isDataOf(open(), input)) return send(input, init);
    while (isDataOf(open(), input)) {
      try {
        const response = await send(input, init);
        // The answer can be cut short too, which SvelteKit would notice only once it reads it.
        await response.clone().arrayBuffer();
        return response;
      } catch {
        await worthAsking();
      }
    }
    return new Promise<never>(() => undefined);
  };
}
