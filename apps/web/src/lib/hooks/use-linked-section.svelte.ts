import { page } from '$app/state';
import { openAround } from '#lib/open-around.js';

/**
 * Opens what is folded around the place that the address leads to (`#privacy`), on every page. Most
 * browsers do so themselves when they load the page, but not all, nor when the app itself goes from
 * another page to this one.
 */
export function useLinkedSection() {
  $effect(() => {
    const target = document.getElementById(decodeURIComponent(page.url.hash.slice(1)));
    if (target && openAround(target)) target.scrollIntoView();
  });
}
