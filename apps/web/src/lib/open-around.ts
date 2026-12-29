/** Opens every folded part that `element` is in, so that it can be seen and have the focus. */
export function openAround(element: Element) {
  let opened = false;
  for (let part = element.parentElement; part; part = part.parentElement) {
    if (!(part instanceof HTMLDetailsElement) || part.open) continue;
    part.open = true;
    opened = true;
  }
  return opened;
}
