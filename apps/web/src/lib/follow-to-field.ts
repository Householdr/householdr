import { openAround } from '#lib/open-around.js';

/**
 * Puts the focus in the field a link on the page leads to, when the link is followed: Firefox
 * doesn't by itself for a day or a time. What can't have the focus, such as a group, is left to the
 * link, as every field is without JavaScript.
 */
export function followToField(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
  const field = document.getElementById(decodeURIComponent(event.currentTarget.hash.slice(1)));
  if (!field) return;
  openAround(field);
  field.focus();
  if (document.activeElement === field) event.preventDefault();
}
