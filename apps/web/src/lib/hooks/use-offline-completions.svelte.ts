import { applyAction, deserialize, type ActionResult } from '$app/forms';
import { beforeNavigate, refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';
import { tick, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { limitWait } from '#lib/answer-limit.js';
import type { ItemOutcome } from '#lib/item-outcome.js';
import { tickKeeper } from '#lib/kept-copy.js';
import { m } from '#lib/paraglide/messages.js';

/** How often to try again while the browser thinks there is a connection, in milliseconds. */
const tryAgain = 30_000;

/**
 * How soon to try again once the browser says there is a connection, in milliseconds: it may say so a
 * moment before requests get through.
 */
const tryAgainOnline = 2000;

/** Why a request on its way is given up and sent again. */
const newConnection = 'new connection';

/** A task someone marked done while there was no connection. */
interface Waiting {
  /** Its name, in case it is gone from the plan by the time it is sent. */
  task: string;
  action: URL;
  body: FormData;
  /** Once sent, it waits for the page to load what the server made of it. */
  state: 'waiting' | 'sending' | 'sent';
  /** Whether it was sent without an answer, so that the server may have it. */
  tried: boolean;
  /** Whether this device keeps it too, so that it stays when the page is left (ADR-0050 §5). */
  stored?: boolean;
}

/** Why a task that was sent later couldn't be marked done after all. */
export interface Refused {
  task: string;
  outcome: ItemOutcome;
}

/**
 * Sends a form as `use:enhance` does. None when no answer came that says whether it went through;
 * `signed-out` when it is sent on to the sign-in page; and `not-theirs` when it isn't of whoever is
 * signed in on this device by now, or the plan isn't theirs to open any more.
 */
async function send(
  { action, body }: Waiting,
  signal: AbortSignal,
): Promise<ActionResult | 'signed-out' | 'not-theirs' | null> {
  try {
    const response = await fetch(action, {
      method: 'POST',
      headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
      cache: 'no-store',
      body,
      signal,
    });
    if (response.status >= 500) return null;
    if (response.status === 404) {
      // What stands before the app, as while it restarts, answers with a page instead.
      const byApp = response.headers.get('content-type')?.includes('application/json');
      return byApp ? 'not-theirs' : null;
    }
    const result: ActionResult = deserialize(await response.text());
    if (result.type === 'redirect') {
      const { pathname } = new URL(result.location, location.href);
      return pathname === resolve('/sign-in') ? 'signed-out' : null;
    }
    const failed: ItemOutcome | undefined = result.type === 'failure' ? result.data : undefined;
    return failed?.problem === 'someone-elses' ? 'not-theirs' : result;
  } catch {
    return null;
  }
}

/**
 * Keeps the tasks someone marks done without a connection, and sends them once there is one
 * (ADR-0019 §7, clarification). They are only in the open page's memory: nothing is stored on the
 * device, and leaving the page or signing out forgets them, which it asks about first, as the browser
 * does before closing it, where it can. A page also forgets what waits when someone else signs in on
 * it. `household` is its id and `page` its data, as each load of it means that the server can be
 * reached. Live updates load the page only once they are sent, when it is free; it does so itself only
 * while they are off. On a device that keeps the reader's own tasks, what they tick of those is stored
 * too (ADR-0050 §5).
 */
export function useOfflineCompletions(
  page: () => {
    you: string;
    flags: Pick<App.Locals['flags'], 'live-updates'>;
  },
  household: () => string,
) {
  const queue = new SvelteMap<string, Waiting>();
  /** What came of the last ones sent. */
  let sent = $state<string[]>([]);
  let refused = $state<Refused[]>([]);
  let sending = false;
  /** Counts what was forgotten, which ends the sending of it. */
  let forgotten = 0;
  /** Whether sending needs signing in again first. */
  let signedOut = $state(false);
  /** The request on its way. */
  let request: AbortController | undefined;
  let you = page().you;

  const waits = (occurrence: string) => {
    const state = queue.get(occurrence)?.state;
    return state === 'waiting' || state === 'sending';
  };
  const anyWaits = () => [...queue.keys()].some(waits);
  /** Whether any would be lost with the page. */
  const anyLost = () => [...queue].some(([id, { stored }]) => !stored && waits(id));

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

  /** Says what became of a tap on the page itself, as a form's answer does. */
  const answer = (data: ItemOutcome) =>
    applyAction({ type: 'success', status: 200, location: location.href, data: { ...data } });

  /** Forgets everything, and what the page says of it, as it isn't for whoever is signed in now. */
  const forget = () => {
    forgotten += 1;
    sending = false;
    request?.abort();
    tickKeeper.current?.release();
    queue.clear();
    sent = [];
    refused = [];
    signedOut = false;
    void answer({});
  };

  /** Sends `entry`, and again when there is a new connection before the answer. */
  const sendOne = async (entry: Waiting) => {
    for (;;) {
      const trying = new AbortController();
      request = trying;
      const answered = limitWait(trying);
      const result = await send(entry, trying.signal);
      answered();
      request = undefined;
      if (result !== null || trying.signal.reason !== newConnection) return result;
    }
  };

  const flush = async () => {
    if (sending || !navigator.onLine) return;
    const waiting = [...queue.keys()].filter(waits);
    if (waiting.length === 0) return;
    sending = true;
    const before = forgotten;
    const done: string[] = [];
    const not: Refused[] = [];
    for (const occurrence of waiting) {
      // As it is now: taken back while an earlier one was sent, or marked done again by others.
      const entry = queue.get(occurrence);
      if (!entry) continue;
      queue.set(occurrence, { ...entry, state: 'sending' });
      const result = await sendOne(entry);
      if (forgotten !== before) return;
      // Leaving the page.
      if (!queue.has(occurrence)) continue;
      if (result !== null) signedOut = result === 'signed-out';
      if (result === null || result === 'signed-out') {
        // Not done yet, as far as known: it waits for the next occasion.
        queue.set(occurrence, { ...entry, tried: entry.tried || result === null });
        continue;
      }
      if (result === 'not-theirs') {
        forget();
        await load();
        return;
      }
      tickKeeper.current?.drop(occurrence);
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

  /** Sends what waits, over a connection known to work: what hangs on an earlier one goes again. */
  const flushAnew = () => {
    request?.abort(newConnection);
    void flush();
  };

  $effect(() => {
    const { you: now } = page();
    untrack(() => {
      if (now !== you) forget();
      you = now;
      // It shows what became of those sent before it.
      for (const [occurrence, { state }] of queue) if (state === 'sent') queue.delete(occurrence);
      flushAnew();
    });
  });

  $effect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    let again: ReturnType<typeof setTimeout> | undefined;
    const online = () => {
      flushAnew();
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
        // What the device keeps outlives the page, but not the signing out (ADR-0050 §5).
        if (confirm(anyLost() ? m['plan.leave']() : m['kept.sign-out']())) {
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
      tickKeeper.current?.release();
    };
  });

  beforeNavigate(({ type, cancel }) => {
    // Closing the page or leaving the app, the browser asks by itself once this is cancelled.
    if (anyLost() && (type === 'leave' || !confirm(m['plan.leave']()))) cancel();
  });

  return {
    /** Whether task `occurrence` waits to be sent, or for the page to show that it is done. */
    has: (occurrence: string) => queue.has(occurrence),
    /** Whether task `occurrence` still waits to be sent. */
    waits,
    /** Whether it stays on the device until then, also when the page is closed (ADR-0050 §5). */
    stays: (occurrence: string) => queue.get(occurrence)?.stored === true,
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
    /** Whether they wait for signing in again. */
    get signedOut() {
      return signedOut && anyWaits();
    },
    /**
     * Keeps what member `by` sent to mark `occurrence` done, unless someone else signed in since.
     * Returns whether it did.
     */
    keep: async (occurrence: string, by: string, entry: Omit<Waiting, 'state'>) => {
      if (by !== page().you) return false;
      // They may still by the time it is sent.
      entry.body.set('by', by);
      // Only what they did alone: anything else names others.
      const stored =
        entry.action.search === '?/complete' &&
        tickKeeper.current?.hold(household(), occurrence) === true;
      queue.set(occurrence, { ...entry, stored, state: 'waiting' });
      await answer({ occurrence, waiting: true });
      return true;
    },
    /**
     * Takes `occurrence` back, unless it is on its way; once it was sent, the page shows that.
     * Returns false when the server may have it already, so that nobody knows whether it is done.
     */
    takeBack: async (occurrence: string) => {
      const entry = queue.get(occurrence);
      const state = entry?.state;
      if (state === 'waiting') {
        tickKeeper.current?.drop(occurrence);
        queue.delete(occurrence);
        if (entry?.tried) return false;
        await answer({ occurrence, undone: true });
      } else if (state === 'sending') {
        await answer({ occurrence, waiting: true });
      } else {
        await answer({ occurrence, completed: true });
        await load();
      }
      return true;
    },
  };
}

export type OfflineCompletions = ReturnType<typeof useOfflineCompletions>;
