import type { Attachment } from 'svelte/attachments';
import { afterNavigate } from '$app/navigation';

/**
 * Closes a list that hangs from its button, a `<details>`, once someone is done with it: with Escape,
 * which leads back to that button, by pressing or tabbing elsewhere, by a link in it, also to a place
 * on this page, and on the next page (UI-7). Nobody tabs to the page itself: SvelteKit puts the focus
 * there for a moment once a form went through. The element itself says whether it is open, as its
 * event comes a moment later, when a quick key may have been pressed already. Without JavaScript it
 * opens and closes by itself.
 */
export function useDropDown(): Attachment<HTMLDetailsElement> {
  let shown: HTMLDetailsElement | null = null;
  afterNavigate(({ type }) => {
    // Opened while the page's scripts were still on their way, it stays open once they run.
    if (shown && type !== 'enter') shown.open = false;
  });
  return (menu) => {
    shown = menu;
    const listening = new AbortController();
    const { signal } = listening;
    const elsewhere = ({ target }: Event) => {
      if (target instanceof Node && !menu.contains(target)) menu.open = false;
    };
    document.addEventListener('pointerdown', elsewhere, { signal });
    document.addEventListener(
      'focusin',
      (event) => {
        if (event.target !== document.body) elsewhere(event);
      },
      { signal },
    );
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
