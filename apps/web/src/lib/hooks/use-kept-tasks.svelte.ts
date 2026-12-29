import { afterNavigate } from '$app/navigation';
import { page } from '$app/state';

/** Whether this browser has anything stored for the app, which it only has for this. */
function anythingStored() {
  try {
    return localStorage.length > 0;
  } catch {
    return false;
  }
}

/**
 * Has this browser keep the reader's own tasks where they chose that, and send what they ticked without
 * a connection (ADR-0050). Its code is loaded only where there is something to keep, send or remove.
 */
export function useKeptTasks() {
  let said = $state<string[]>([]);
  $effect(() => {
    // Another object each time the page loads anything, as its tasks may have changed.
    const { tasksHere: now = null } = page.data;
    if (!now?.keeps && !anythingStored()) return;
    import('#lib/kept-tasks.js').then(
      ({ follow }) => {
        follow(now, (lines) => (said = lines));
      },
      () => undefined,
    );
  });
  afterNavigate(() => (said = []));
  return {
    /** What became of what was ticked without a connection, in words. */
    get said() {
      return said;
    },
  };
}
