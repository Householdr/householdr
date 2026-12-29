import type { Attachment } from 'svelte/attachments';
import { afterNavigate } from '$app/navigation';

/**
 * Closes a menu of the top bar, a `<details>`, once someone is done with it: with Escape, which leads
 * back to what opened it, by pressing or tabbing elsewhere, and on the next page (UI-7). Without
 * JavaScript it opens and closes by itself.
 */
export function useBarMenu() {
  let open = $state(false);
  afterNavigate(() => {
    open = false;
  });
  const closing: Attachment<HTMLDetailsElement> = (menu) => {
    const listening = new AbortController();
    const { signal } = listening;
    const elsewhere = ({ target }: Event) => {
      if (target instanceof Node && !menu.contains(target)) open = false;
    };
    document.addEventListener('pointerdown', elsewhere, { signal });
    document.addEventListener('focusin', elsewhere, { signal });
    menu.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        open = false;
        menu.querySelector('summary')?.focus();
      },
      { signal },
    );
    return () => {
      listening.abort();
    };
  };
  return {
    get open() {
      return open;
    },
    set open(value) {
      open = value;
    },
    closing,
  };
}
