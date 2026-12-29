import type { Attachment } from 'svelte/attachments';
import { afterNavigate } from '$app/navigation';

/**
 * Closes a menu of the top bar, a `<details>`, once someone is done with it: with Escape, which leads
 * back to what opened it, by pressing or tabbing elsewhere, by a link in it, also to a place on this
 * page, and on the next page (UI-7). The element
 * itself says whether it is open, as its event comes a moment later, when a quick key may have been
 * pressed already. Without JavaScript it opens and closes by itself.
 */
export function useBarMenu(): Attachment<HTMLDetailsElement> {
  let shown: HTMLDetailsElement | null = null;
  afterNavigate(() => {
    if (shown) shown.open = false;
  });
  return (menu) => {
    shown = menu;
    const listening = new AbortController();
    const { signal } = listening;
    const elsewhere = ({ target }: Event) => {
      if (target instanceof Node && !menu.contains(target)) menu.open = false;
    };
    document.addEventListener('pointerdown', elsewhere, { signal });
    document.addEventListener('focusin', elsewhere, { signal });
    menu.addEventListener(
      'click',
      ({ target }) => {
        if (target instanceof Element && target.closest('a')) menu.open = false;
      },
      { signal },
    );
    menu.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !menu.open) return;
        event.preventDefault();
        menu.open = false;
        menu.querySelector('summary')?.focus();
      },
      { signal },
    );
    return () => {
      shown = null;
      listening.abort();
    };
  };
}
