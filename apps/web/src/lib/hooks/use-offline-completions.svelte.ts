import { applyAction, deserialize, type ActionResult } from '$app/forms';
import { beforeNavigate, refreshAll } from '$app/navigation';
import { tick, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { ItemOutcome } from '#lib/item-outcome.js';
import { m } from '#lib/paraglide/messages.js';

/** How often to try again while the browser thinks there is a connection, in milliseconds. */
const tryAgain = 30_000;

/**
 * How soon to try again once the browser says there is a connection, in milliseconds: it may say so a
 * moment before requests get through.
 */
const tryAgainOnline = 2000;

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
    // Signed out meanwhile, it was sent on to the sign-in page.
    if (response.status >= 500 || response.redirected) return null;
    const result: ActionResult = deserialize(await response.text());
    return result.type === 'redirect' ? null : result;
  } catch {
    return null;
  }
}

/**
 * Keeps the tasks someone marks done without a connection, and sends them once there is one
 * (ADR-0019 §7, clarification). They are only in the open page's memory: nothing is stored on the
 * device, and leaving the page or signing out forgets them, which it asks about first, as the browser
 * does before closing it, where it can. `page` is its data, as each load of it means that the server
 * can be reached. Live updates load the page only once they are sent, when it is free; it does so
 * itself only while they are off.
 */
export function useOfflineCompletions(
  page: () => {
    you: string;
    flags: Pick<App.Locals['flags'], 'offline-completions' | 'live-updates'>;
  },
) {
  const queue = new SvelteMap<string, Waiting>();
  /** What came of the last ones sent. */
  let sent = $state<string[]>([]);
  let refused = $state<Refused[]>([]);
  let sending = false;

  const waits = (occurrence: string) => {
    const state = queue.get(occurrence)?.state;
    return state === 'waiting' || state === 'sending';
  };
  const anyWaits = () => [...queue.keys()].some(waits);

  /**
   * Loads the page, to show what was sent, with the focus kept. Not while any still waits: when a
   * load fails, an error page takes its place, and they would be lost with it.
   */
  const load = async () => {
    if (!navigator.onLine || anyWaits()) return;
    const focused = document.activeElement?.id;
    await refreshAll();
    await tick();
    if (focused && document.activeElement === document.body) {
      document.getElementById(focused)?.focus();
    }
  };

  const flush = async () => {
    if (sending || !navigator.onLine) return;
    const waiting = [...queue.keys()].filter(waits);
    if (waiting.length === 0) return;
    sending = true;
    const done: string[] = [];
    const not: Refused[] = [];
    for (const occurrence of waiting) {
      // As it is now: taken back while an earlier one was sent, or marked done again by others.
      const entry = queue.get(occurrence);
      if (!entry) continue;
      queue.set(occurrence, { ...entry, state: 'sending' });
      const result = await send(entry);
      if (result === null) {
        // No answer: it waits for the next occasion.
        queue.set(occurrence, entry);
        continue;
      }
      const outcome = result.type === 'failure' ? (result.data as ItemOutcome) : {};
      const success = result.type === 'success';
      // Done, by them or by someone else before: it stays so until the page's own data tells.
      if (success || outcome.problem === 'already-done') {
        queue.set(occurrence, { ...entry, state: 'sent' });
      } else {
        queue.delete(occurrence);
      }
      if (success) done.push(entry.task);
      else not.push({ task: entry.task, outcome });
    }
    sending = false;
    // What the last round came to stays until there is something new to say.
    if (done.length === 0 && not.length === 0) return;
    sent = done;
    refused = not;
    if (!page().flags['live-updates']) await load();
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
    let again: ReturnType<typeof setTimeout> | undefined;
    const online = () => {
      void flush();
      clearTimeout(again);
      again = setTimeout(() => void flush(), tryAgainOnline);
    };
    window.addEventListener('online', online, { signal });
    document.addEventListener('visibilitychange', () => void flush(), { signal });
    // Signing out is sent before the page is left, so the question comes before that.
    window.addEventListener(
      'submit',
      (event) => {
        const signsOut = (event.target as HTMLElement).matches('form[action$="?/signOut"]');
        if (!signsOut || !anyWaits()) return;
        if (confirm(m['plan.leave']())) {
          queue.clear();
        } else {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true, signal },
    );
    const trying = setInterval(() => void flush(), tryAgain);
    return () => {
      clearTimeout(again);
      clearInterval(trying);
      listening.abort();
    };
  });

  beforeNavigate(({ type, cancel }) => {
    // Closing the page or leaving the app, the browser asks by itself once this is cancelled.
    if (anyWaits() && (type === 'leave' || !confirm(m['plan.leave']()))) cancel();
  });

  /** Says what became of a tap on the page itself, as a form's answer does. */
  const answer = (data: ItemOutcome) =>
    applyAction({ type: 'success', status: 200, location: location.href, data: { ...data } });

  return {
    /** Whether task `occurrence` waits to be sent, or for the page to show that it is done. */
    has: (occurrence: string) => queue.has(occurrence),
    /** Whether task `occurrence` still waits to be sent. */
    waits,
    /** Whether any task still waits to be sent. */
    get waiting() {
      return anyWaits();
    },
    get sent() {
      return sent;
    },
    get refused() {
      return refused;
    },
    /** Whether tasks marked done are kept at all while they can't be sent. */
    keeps: () => page().flags['offline-completions'],
    /** Keeps `body`, sent to `action`, which marks `occurrence` of `task` done. */
    keep: async (occurrence: string, task: string, action: URL, body: FormData) => {
      // Someone else may have signed in by the time it is sent; it isn't theirs.
      body.set('by', page().you);
      queue.set(occurrence, { task, action, body, state: 'waiting' });
      await answer({ occurrence, waiting: true });
    },
    /** Takes `occurrence` back, unless it is on its way; once it was sent, the page shows that. */
    takeBack: async (occurrence: string) => {
      const state = queue.get(occurrence)?.state;
      if (state === 'waiting') {
        queue.delete(occurrence);
        await answer({ occurrence, undone: true });
      } else if (state === 'sending') {
        await answer({ occurrence, waiting: true });
      } else {
        await answer({ occurrence, completed: true });
        await load();
      }
    },
  };
}

export type OfflineCompletions = ReturnType<typeof useOfflineCompletions>;
