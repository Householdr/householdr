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
    /** Sends a form, keeping its fields. */
    send: (() =>
      ({ update }) =>
        update({ reset: false, refreshAll: true })) satisfies SubmitFunction,
  };
}
