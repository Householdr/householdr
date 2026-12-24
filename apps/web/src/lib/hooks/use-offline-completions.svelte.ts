import { applyAction, deserialize, type ActionResult } from '$app/forms';
import { beforeNavigate } from '$app/navigation';
import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { ItemOutcome } from '#lib/hooks/use-plan.svelte.js';

/** A task someone marked done while there was no connection. */
interface Waiting {
  /** Its name, in case it is gone from the plan by the time it is sent. */
  task: string;
  action: URL;
  body: FormData;
  /** Once sent, it waits for the page to load what the server made of it. */
  state: 'waiting' | 'sending' | 'sent';
}

/** Why a task that was sent later couldn't be marked done after all. */
export interface Refused {
  task: string;
  outcome: ItemOutcome;
}

/** Sends a form as `use:enhance` does. None when no answer came that says whether it went through. */
async function send({ action, body }: Waiting): Promise<ActionResult | null> {
  try {
    const response = await fetch(action, {
      method: 'POST',
      headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
      cache: 'no-store',
      body,
    });
    if (response.status >= 500) return null;
    // Signed out meanwhile, it was sent on to the sign-in page.
    if (response.redirected) return { type: 'redirect', status: 303, location: response.url };
    return deserialize(await response.text());
  } catch {
    return null;
  }
}

/**
 * Keeps the tasks someone marks done without a connection, and sends them once there is one
 * (ADR-0019 §7, clarification). They are only in the open page's memory: nothing is stored on the
 * device, and closing the page forgets them, which the browser asks about first where it can.
 * `page` is its data, as each load of it means that the server can be reached. Sending
 * never loads the page or moves the focus itself: live updates do the first when the page is free.
 */
export function useOfflineCompletions(
  page: () => { you: string; flags: Pick<App.Locals['flags'], 'offline-completions'> },
) {
  const queue = new SvelteMap<string, Waiting>();
  /** What came of the last ones sent. */
  let sent = $state<string[]>([]);
  let refused = $state<Refused[]>([]);
  let sending = false;

  const flush = async () => {
    if (sending || !navigator.onLine) return;
    const waiting = [...queue].filter(([, { state }]) => state === 'waiting');
    if (waiting.length === 0) return;
    sending = true;
    const done: string[] = [];
    const not: Refused[] = [];
    for (const [occurrence, entry] of waiting) {
      // Taken back while an earlier one was sent.
      if (!queue.has(occurrence)) continue;
      queue.set(occurrence, { ...entry, state: 'sending' });
      const result = await send(entry);
      if (result === null) {
        // Not reached after all: it waits for the next occasion, and so do the others.
        queue.set(occurrence, entry);
        break;
      }
      if (result.type === 'success') {
        queue.set(occurrence, { ...entry, state: 'sent' });
        done.push(entry.task);
      } else {
        queue.delete(occurrence);
        const outcome = result.type === 'failure' ? (result.data as ItemOutcome) : {};
        not.push({ task: entry.task, outcome });
      }
    }
    sending = false;
    sent = done;
    refused = not;
  };

  $effect(() => {
    page();
    untrack(() => {
      // It shows what became of those sent before it.
      for (const [occurrence, { state }] of queue) if (state === 'sent') queue.delete(occurrence);
      void flush();
    });
  });

  $effect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener('online', () => void flush(), { signal });
    document.addEventListener('visibilitychange', () => void flush(), { signal });
    return () => {
      listening.abort();
    };
  });

  beforeNavigate(({ willUnload, cancel }) => {
    if (willUnload && [...queue.values()].some(({ state }) => state !== 'sent')) cancel();
  });

  /** Says what became of a tap on the page itself, as a form's answer does. */
  const answer = (data: ItemOutcome) =>
    applyAction({ type: 'success', status: 200, location: location.href, data: { ...data } });

  return {
    /** Whether task `occurrence` waits to be sent, or for the page to show that it was. */
    has: (occurrence: string) => queue.has(occurrence),
    get sent() {
      return sent;
    },
    get refused() {
      return refused;
    },
    /** Whether tasks marked done are kept at all while they can't be sent. */
    keeps: () => page().flags['offline-completions'],
    /** Keeps `body`, sent to `action`, which marks `task` done. */
    keep: async (task: string, action: URL, body: FormData) => {
      const occurrence = String(body.get('occurrence'));
      // Someone else may have signed in by the time it is sent; it isn't theirs.
      body.set('by', page().you);
      queue.set(occurrence, { task, action, body, state: 'waiting' });
      await answer({ occurrence, waiting: true });
    },
    /** Takes `occurrence` back, unless it is on its way already. */
    takeBack: async (occurrence: string) => {
      const waiting = queue.get(occurrence)?.state === 'waiting';
      if (waiting) queue.delete(occurrence);
      await answer(waiting ? { occurrence, undone: true } : { occurrence, waiting: true });
    },
  };
}

export type OfflineCompletions = ReturnType<typeof useOfflineCompletions>;
