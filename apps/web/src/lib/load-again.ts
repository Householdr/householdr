import { refreshAll } from '$app/navigation';

/** Whether `body`, a page's data as SvelteKit sends it, says that a part of it failed to load. */
function failedIn(body: string) {
  const { nodes } = JSON.parse(body.split('\n', 1)[0] ?? '') as {
    nodes?: ({ type: string; error?: { status?: number } } | null)[];
  };
  return nodes?.some((node) => node?.type === 'error' && (node.error?.status ?? 500) >= 500);
}

/**
 * Loads the open page again, and tells whether that worked. When the connection or the server fails,
 * the page stays as it is, with what is being entered on it (ADR-0019 §4).
 *
 * `refreshAll` can't do that by itself: it would show the error page then, or load the page anew. So
 * this answers its one request for the page's data, which SvelteKit makes with `window.fetch` so that
 * it can be replaced. A failed one is never answered, and the next load takes its place. That someone
 * may no longer open the page isn't a failure: the guard's answer is shown.
 */
export async function loadAgain(): Promise<boolean> {
  const original = fetch;
  let failed = () => {};
  const failure = new Promise<false>((resolve) => {
    failed = () => {
      resolve(false);
    };
  });
  const answering: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (!url.pathname.endsWith('/__data.json')) return original(input, init);
    restore();
    try {
      const response = await original(input, init);
      const body = await response.clone().text();
      const busy = response.status >= 500 || response.status === 429;
      if (!busy && !(response.ok && failedIn(body))) return response;
    } catch {
      // Offline, or cut off halfway.
    }
    failed();
    return new Promise<never>(() => {});
  };
  const restore = () => {
    if (window.fetch === answering) window.fetch = original;
  };
  window.fetch = answering;
  try {
    return await Promise.race([
      refreshAll().then(
        () => true,
        () => false,
      ),
      failure,
    ]);
  } finally {
    restore();
  }
}
