import type { SubmitFunction } from '$app/forms';

/**
 * Sends one form of a page at a time (CODE-9): another submit while one is under way sends nothing,
 * so its answer can't take the place of what is shown only once, such as new recovery codes.
 * `after` handles the answer, for every form it is given to.
 */
export function useOneSubmit() {
  let sending = false;
  return (after: Exclude<Awaited<ReturnType<SubmitFunction>>, void>): SubmitFunction =>
    ({ cancel }) => {
      if (sending) {
        cancel();
        return;
      }
      sending = true;
      return async (answer) => {
        try {
          await after(answer);
        } finally {
          sending = false;
        }
      };
    };
}
