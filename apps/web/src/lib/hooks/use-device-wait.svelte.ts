import { goto, refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { keepingFocus } from '#lib/enhance.js';

/** How long to wait between two times of asking: the interval of RFC 8628 (ADR-0010 §4). */
const interval = 5000;

/**
 * Asks every few seconds whether another device approved this one, while `code` is shown, and goes
 * on once it did. The page's button does the same where scripts don't run (PRIN-5).
 */
export function useDeviceWait(code: () => string | undefined) {
  /** Whether a code stopped working while the page was open. */
  let expired = $state(false);

  async function ask() {
    const response = await fetch('/sign-in/device/session', { method: 'POST' });
    if (!response.ok) return;
    const { state } = (await response.json()) as { state: string };
    if (state === 'signed-in') {
      await goto(onTheWayBack(resolve('/signed-in'), page.url), { refreshAll: true });
    }
    if (state === 'expired') {
      expired = true;
      // It takes the buttons under the code with it (UI-7).
      await keepingFocus(document.activeElement, refreshAll);
    }
  }

  $effect(() => {
    if (!code()) return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const wait = () => {
      timer = setTimeout(() => {
        // Without an answer, such as while offline, it asks again later.
        void ask()
          .catch(() => undefined)
          .finally(() => {
            if (!stopped) wait();
          });
      }, interval);
    };
    wait();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  });

  return {
    /** Whether the last code stopped working, and none has taken its place. */
    get expired() {
      return expired && code() === undefined;
    },
  };
}
