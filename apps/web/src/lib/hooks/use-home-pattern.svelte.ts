import type { SubmitFunction } from '$app/forms';
import { timesFor } from '#lib/home-pattern.js';

/**
 * What the form for when a member is usually here needs besides its data (CODE-9): it keeps what
 * was entered and loads the page again after every answer, as without JavaScript, and what a shown
 * `answer` says goes once the form says something else. A shape chosen gets the times that suit it.
 */
export function useHomePattern(answer: () => unknown) {
  let changedSince = $state.raw<unknown>();
  return {
    /** Whether the form still says what the last answer was about. */
    get current() {
      return changedSince === undefined || changedSince !== answer();
    },
    /** Notes that the form was changed, and with another shape starts on its times (`timesFor`). */
    change: ({ target, currentTarget }: Event & { currentTarget: HTMLFormElement }) => {
      changedSince = answer();
      if (!(target instanceof HTMLInputElement) || target.name !== 'kind') return;
      const field = (name: string) => currentTarget.elements.namedItem(name);
      const [from, to] = [field('from'), field('to')];
      if (!(from instanceof HTMLInputElement) || !(to instanceof HTMLInputElement)) return;
      const times = timesFor(target.value, { from: from.value, to: to.value });
      from.value = times.from;
      to.value = times.to;
    },
    /**
     * Sends a form, keeping its fields. After a preview the focus goes back to where it was (UI-7),
     * since SvelteKit moves it to the start of the page after every action that succeeds.
     */
    send: (({ action }) => {
      const focused = document.activeElement;
      return async ({ result, update }) => {
        await update({ reset: false, refreshAll: true });
        const previewed = action.search === '?/preview' && result.type === 'success';
        if (previewed && focused instanceof HTMLElement) focused.focus({ preventScroll: true });
      };
    }) satisfies SubmitFunction,
  };
}
