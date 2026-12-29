import { page } from '$app/state';
import { openAround } from '#lib/open-around.js';

/**
 * Opens what is folded around the place that the address leads to (`#privacy`), on every page. Most
 * browsers do so themselves when they load the page, but not all, nor when the app itself goes from
 * another page to this one. Only a new address does: loading the data again makes a new `page.url`
 * too, and must not open or move anything under the reader (UI-12).
 */
export function useLinkedSection() {
  const address = $derived(page.url.href);
  $effect(() => {
    const target = document.getElementById(decodeURIComponent(new URL(address).hash.slice(1)));
    if (target && openAround(target)) target.scrollIntoView();
  });
}
