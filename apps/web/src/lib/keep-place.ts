/** What moves something on the page itself, as if it had no scrolling of its own. */
const root = () => document.documentElement;

/**
 * Remembers where the rows of the page's lists are, before what someone else did changes them, and
 * gives what puts them back after it, so that nothing moves under the reader's finger (UI-12). A row
 * never gets lower than it was, until its reader opens or closes it; and the row in the middle of the
 * screen stays where it is on it, when others came or went above it. The browser's own way to do so
 * does nothing at the top of a page, where this makes the room that scrolling needs.
 */
export function keepPlace() {
  const main = document.querySelector('main');
  const rows = Array.from(main?.querySelectorAll<HTMLElement>('[data-row]') ?? [], (row) => {
    const { top, height } = row.getBoundingClientRect();
    return { row, top, height, off: Math.abs(top + height / 2 - innerHeight / 2) };
  });
  // Folded in something, a row has no height.
  const inSight = rows
    .filter(({ top, height }) => height > 0 && top + height > 0 && top < innerHeight)
    .toSorted((a, b) => a.off - b.off);
  // Not both at once.
  root().style.overflowAnchor = 'none';

  return () => {
    for (const { row, height } of rows) {
      if (row.isConnected && height > 0 && row.getBoundingClientRect().height < height) {
        row.style.minHeight = `${String(height)}px`;
      }
    }
    const kept = inSight.find(({ row }) => row.isConnected);
    if (main && kept) {
      const moved = () => kept.row.getBoundingClientRect().top - kept.top;
      const back = () => {
        scrollBy({ top: moved(), behavior: 'instant' });
      };
      back();
      const short = moved();
      if (Math.abs(short) >= 1) {
        const [side, was] =
          short < 0
            ? (['marginTop', getComputedStyle(main).marginTop] as const)
            : (['paddingBottom', getComputedStyle(main).paddingBottom] as const);
        main.style[side] = `${String(parseFloat(was) + Math.abs(short))}px`;
        back();
      }
    }
    requestAnimationFrame(() => {
      root().style.overflowAnchor = '';
    });
  };
}

/** Lets the row that `target` is in be as high as it is, now that its reader opens or closes it. */
export function letRowGo(target: EventTarget | null) {
  const row = target instanceof Element ? target.closest<HTMLElement>('[data-row]') : null;
  if (row) row.style.minHeight = '';
}
