import { page } from '$app/state';

/**
 * Opens the folded section that the address leads into (`#privacy`). Most browsers do so themselves
 * when they load the page, but not all, nor when the app itself goes from another page to this one.
 */
export function useLinkedSection() {
  $effect(() => {
    const target = document.getElementById(page.url.hash.slice(1));
    const section = target?.closest('details');
    if (!target || !section || section.open) return;
    section.open = true;
    target.scrollIntoView();
  });
}
