import { page } from '$app/state';

/**
 * Which household's menu the page shows, if any (ADR-0011 §2, clarification): its pages do, but for
 * comparing tasks, whose questions come one after the other, on a head's device for a child too.
 */
export function useMenu() {
  const household = $derived(
    page.data.menu && !page.error && !page.route.id?.includes('/comparisons')
      ? page.params['household']
      : undefined,
  );
  return {
    get household() {
      return household;
    },
    /** Whether it is a household of one, without a page about dividing (ADR-0036 §2). */
    get alone() {
      return Boolean(page.data.alone);
    },
    /** The page's own address, which one of the menu's links may lead to. */
    get path() {
      return page.url.pathname;
    },
  };
}
