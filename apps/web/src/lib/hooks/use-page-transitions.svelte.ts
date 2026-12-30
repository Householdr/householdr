import { onNavigate } from '$app/navigation';
import { directionOf } from '#lib/page-depth.js';

/**
 * Page transitions by depth (ADR-0008 §7, clarification): a deeper page comes in over this one from
 * the end side, and going back up, this one slides off to it; pages at the same depth just change.
 * The browser's View Transitions draw it, where there are any; app.css says how. Never under
 * `prefers-reduced-motion` (UI-13, ADR-0011).
 *
 * A page waits for the browser's picture of the one before it, a frame or more. SvelteKit puts it in
 * place after that, also when someone has gone back meanwhile (sveltejs/kit#17492). So the page they
 * went to waits until it is there, and then takes its place: otherwise the address would say one page
 * and the window show another.
 */
export function usePageTransitions() {
  /** Settles once the last page that changed is in its place. */
  let inPlace: Promise<void> = Promise.resolve();

  onNavigate(async (navigation) => {
    const before = inPlace;
    inPlace = navigation.complete.catch(() => undefined);
    await before;
    if (!navigation.from || !navigation.to) return;
    if (!('startViewTransition' in document)) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const direction = directionOf(navigation.from.url, navigation.to.url);
    if (!direction) return;
    const root = document.documentElement;
    root.dataset.transition = direction;
    await new Promise<void>((resolve) => {
      const transition = document.startViewTransition(async () => {
        resolve();
        // Left before it was there, it doesn't move.
        await navigation.complete.catch(() => {
          transition.skipTransition();
        });
      });
      // Skipped, it is never ready, which is no error.
      transition.ready.catch(() => undefined);
      void transition.finished.finally(() => {
        delete root.dataset.transition;
      });
    });
  });
}
