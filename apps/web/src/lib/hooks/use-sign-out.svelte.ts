import type { SubmitFunction } from '$app/forms';

/**
 * Signs out in place. Without a connection the page stays, and says that they are still signed in; a
 * fault of the server is shown as any other.
 */
export function useSignOut() {
  let unreached = $state(false);

  const submit: SubmitFunction = () => {
    // It comes back for every attempt, so that each is told (UI-12).
    unreached = false;
    return async ({ result, update }) => {
      // An answer of the app has a status of its own, and one of what stands before it has it in the
      // error. SvelteKit makes up a 500 when none came at all.
      if (result.type === 'error' && result.status === undefined && result.error.status === 500) {
        unreached = true;
        return;
      }
      await update();
    };
  };

  return {
    submit,
    /** Whether the last attempt found no connection. */
    get unreached() {
      return unreached;
    },
  };
}
