import { page } from '$app/state';

/**
 * Stops a form from being sent without a connection, which would take its page away with what was
 * entered on it (ADR-0019 §7). A form that waits for one by itself says so with `data-waits`.
 */
export function useOfflineForms() {
  let stopped = $state(false);

  $effect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    // On the window, so before the page, or anything else that follows its forms, hears of it.
    window.addEventListener(
      'submit',
      (event) => {
        if (navigator.onLine || !page.data.flags['offline-completions']) return;
        if (event.target instanceof HTMLElement && 'waits' in event.target.dataset) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stopped = true;
      },
      { capture: true, signal },
    );
    window.addEventListener('online', () => (stopped = false), { signal });
    return () => {
      listening.abort();
    };
  });

  return {
    /** Whether a form was stopped, and there is still no connection. */
    get stopped() {
      return stopped;
    },
  };
}
