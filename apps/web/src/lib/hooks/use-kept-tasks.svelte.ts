import { afterNavigate } from '$app/navigation';
import { page } from '$app/state';
import type KeptTasksSaid from '#lib/components/KeptTasksSaid.svelte';
import { showStopped } from '#lib/hooks/use-offline-forms.svelte.js';

/** Brings what became of the ticks in view, or keeps what has the focus clear of it (UI-7). */
export const showSaid = (said: HTMLElement) =>
  showStopped({ by: document.activeElement ?? said })(said);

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
  /** What shows that, loaded with the rest. */
  let Said = $state.raw<typeof KeptTasksSaid>();
  $effect(() => {
    // Another object each time the page loads anything, as its tasks may have changed.
    const { tasksHere: now = null } = page.data;
    if (!now?.keeps && !anythingStored()) return;
    Promise.all([
      import('#lib/kept-tasks.js'),
      import('#lib/components/KeptTasksSaid.svelte'),
    ]).then(
      ([{ follow }, { default: component }]) => {
        Said = component;
        follow(now, (lines) => (said = lines));
      },
      () => undefined,
    );
  });
  afterNavigate(() => (said = []));
  return {
    get Said() {
      return Said;
    },
    /** What became of what was ticked without a connection, in words. */
    get said() {
      return said;
    },
  };
}
