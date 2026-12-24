import type { SubmitFunction } from '$app/forms';

/**
 * What the form for when a member is usually here needs besides its data (CODE-9): it keeps what
 * was entered and loads the page again after every answer, as without JavaScript, and what a shown
 * `answer` says goes once the form says something else.
 */
export function useHomePattern(answer: () => unknown) {
  let changedSince = $state.raw<unknown>();
  return {
    /** Whether the form still says what the last answer was about. */
    get current() {
      return changedSince === undefined || changedSince !== answer();
    },
    /** Notes that the form was changed. */
    change: () => {
      changedSince = answer();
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
