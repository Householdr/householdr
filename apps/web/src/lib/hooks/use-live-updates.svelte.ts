import { afterNavigate, refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { tick } from 'svelte';
import { completionsSaid, showsPlan, weekTurned } from '#lib/completions-said.js';
import { keepEntered } from '#lib/entered.js';
import { loadLost } from '#lib/keep-open-page.js';
import { m } from '#lib/paraglide/messages.js';
import type { ChangeType } from '@householdr/application';

/**
 * How long a hidden page keeps its stream, one that was refused waits, as does a load that was lost
 * again, and the pages open at midnight take to load again between them, in milliseconds.
 */
const minute = 60_000;

/** How soon a load that was lost is tried again the first time, in milliseconds. */
const soon = 3000;

/** How soon to look again whether a page that is in use is free, in milliseconds. */
const lookAgain = 1000;

/** What changed since the page last loaded. */
interface Changes {
  /**
   * Whether what its lists have may be elsewhere in them: anything but a task done or undone in the
   * plan, which stays where it is.
   */
  reorders: boolean;
  /** Whether someone else changed any of it, as far as known. */
  others: boolean;
  /** And whether they did themselves, here or elsewhere. */
  own: boolean;
  /** What others did that is worth saying: tasks done or undone, or a changed plan. */
  said: { completion: boolean; plan: boolean };
}

/** What keeps the focus where it was: the element, and what it is in, the nearest first. */
function focusPath() {
  const path: HTMLElement[] = [];
  let element = document.activeElement;
  while (element instanceof HTMLElement && element !== document.body) {
    path.push(element);
    element = element.parentElement;
  }
  return path;
}

/**
 * Gives the focus back when loading took its element away or moved it: to the element, or to the
 * nearest thing it was in that is still there, without scrolling (ADR-0019 §4).
 */
function keepFocus(path: HTMLElement[]) {
  if (document.activeElement !== document.body) return;
  const [element] = path;
  // Made again elsewhere on the page, as in a task that went to someone else, it keeps its id.
  const again = element?.id ? document.getElementById(element.id) : null;
  for (const nearest of [again, ...path]) {
    if (!nearest?.isConnected) continue;
    if (nearest !== again && nearest !== element && nearest.tabIndex < 0) nearest.tabIndex = -1;
    nearest.focus({ preventScroll: true });
    // What is folded, such as a task that went to someone else's list, can't have it.
    if (document.activeElement === nearest) return;
  }
}

/**
 * Why the stream at `url` was refused, which an `EventSource` doesn't tell: `gone` when the reader
 * may no longer open the page, `off` when no page follows changes any more, or `busy` when it is
 * worth trying again, as while the server restarts.
 */
async function refusal(url: string): Promise<'gone' | 'off' | 'busy'> {
  const asking = new AbortController();
  try {
    // To the sign-in page once signed out; it is never followed.
    const response = await fetch(url, { redirect: 'manual', signal: asking.signal });
    if (response.status === 404 || response.type === 'opaqueredirect') return 'gone';
    return response.status === 204 ? 'off' : 'busy';
  } catch {
    return 'busy';
  } finally {
    // It may be a stream after all.
    asking.abort();
  }
}

/**
 * Keeps an open page of household `household` as it is now (ADR-0019 §1, §3, §4): it holds one
 * stream, which says only that something changed, and loads the page again when that is of a kind
 * the page shows, by its data's `live`, or the household's day turned, by its `nextDayIn`. It waits
 * while a form is being filled in, is on its way or didn't go through, a choice is open, a task
 * marked done still waits to be sent, a finger or button is down, something is dragged, or the
 * pointer is on a list that may get another order; `waiting` then says so. It never moves the focus
 * or the scroll position. `said` tells what others changed, for the live region.
 */
export function useLiveUpdates(household: () => string) {
  let waiting = $state(false);
  let said = $state('');

  const url = $derived(
    page.data.flags['live-updates'] && page.data.live
      ? resolve('/households/[household]/live', { household: household() })
      : null,
  );
  /** Which page is open, so that each gets its own stream: it may show data from before it opened. */
  const route = $derived(page.route.id);

  /** The forms being filled in: typed or chosen in, and not gone through since. */
  let edited: Element[] = [];
  /** What was entered since the last load began, on the page it began on. */
  let entered = keepEntered();
  /** The form on its way to the server. */
  let sent: Element | undefined;
  // What came of it. The page loads again with it, and moves the focus itself (UI-7).
  $effect(() => {
    if (page.form === null) return;
    if (page.status < 400 && sent) {
      edited = edited.filter((form) => form !== sent);
      entered.forget(sent);
    }
    sent = undefined;
  });
  afterNavigate(() => {
    edited = [];
    entered = keepEntered();
    sent = undefined;
  });

  /** Has the open page load again, as another day began in the household. */
  let dayTurned = () => {};

  $effect(() => {
    if (!url || !route) return;
    let source: EventSource | undefined;
    let changes: Changes | undefined;
    let loading = false;
    let pressed = false;
    let dragging = false;
    /** Whether the server answered that the reader may no longer open the page. */
    let gone = false;
    let hiddenAt = 0;
    /** Until when a page whose last load was lost waits, unless it hears from the server first. */
    let lostUntil = 0;
    /** How many loads were lost since the last one that came through. */
    let lost = 0;
    let reconnecting: ReturnType<typeof setTimeout> | undefined;
    let closing: ReturnType<typeof setTimeout> | undefined;
    let looking: ReturnType<typeof setTimeout> | undefined;
    const listening = new AbortController();
    const editing = () => edited.some((form) => form.isConnected);
    const inUse = ({ reorders }: Changes) =>
      pressed ||
      dragging ||
      editing() ||
      sent?.isConnected === true ||
      // Only a form that shows: a choice may have others folded in it. The plan's lists are open to be
      // read, not to choose in.
      [...document.querySelectorAll('main details[open]:not([data-list]) form')].some(
        (form) => !form.closest('details:not([open])'),
      ) ||
      // A load that fails would lose what waits to be sent (ADR-0019 §7).
      document.querySelector('main[data-unsent]') !== null ||
      // A touch leaves `:hover` behind; only a mouse rests on a list, or on the bar that says so.
      (matchMedia('(hover: hover)').matches &&
        document.querySelector(
          reorders ? 'main li:hover, [data-live-waiting]:hover' : '[data-live-waiting]:hover',
        ) !== null);

    /**
     * Whether the page just heard from the server. Without that it stays as it is, as `refreshAll`
     * puts an error in its place when it fails; the stream loads everything again once it is back.
     * It stays as well when the connection goes during a load (`keepOpenPage`). A server that keeps the
     * stream open but can't load the page still ends on an error page, as going to any page would.
     */
    const inTouch = () => navigator.onLine && (gone || source?.readyState === EventSource.OPEN);

    const load = async ({ said: worth }: Changes) => {
      const before = page.data;
      const path = focusPath();
      said = '';
      const during = keepEntered();
      entered = during;
      const lostBefore = lost;
      await refreshAll();
      await tick();
      // The reader went to another page meanwhile, which has nothing to put back or to say.
      if (entered !== during) return;
      if (lost > lostBefore) {
        // The page is as it was, so what is worth saying is said once a load came through.
        changed({ reorders: true, others: true, own: true, said: worth });
        return;
      }
      lost = 0;
      during.putBack();
      keepFocus(path);
      // Of a plan, only that it changed: never what moved, why, or whose doing it was.
      if (worth.plan || weekTurned(before, page.data)) said = m['live.plan-changed']();
      else if (worth.completion) said = completionsSaid(before, page.data);
    };

    const settle = () => {
      clearTimeout(looking);
      // A load may end after its page was left.
      if (!changes || loading || listening.signal.aborted) return;
      if (!inTouch() || Date.now() < lostUntil || inUse(changes)) {
        looking = setTimeout(() => {
          // Their own change needs no word, except in a form: they may have made it elsewhere.
          waiting =
            changes !== undefined &&
            inUse(changes) &&
            (changes.others || (changes.own && editing()));
          settle();
        }, lookAgain);
        return;
      }
      const found = changes;
      changes = undefined;
      waiting = false;
      loading = true;
      void load(found).finally(() => {
        loading = false;
        settle();
      });
    };

    const changed = (found: Changes) => {
      changes = {
        reorders: found.reorders || changes?.reorders === true,
        others: found.others || changes?.others === true,
        own: found.own || changes?.own === true,
        said: {
          completion: found.said.completion || changes?.said.completion === true,
          plan: found.said.plan || changes?.said.plan === true,
        },
      };
      settle();
    };

    dayTurned = () => {
      // A page that is hidden loads as it is seen again.
      if (!source) return;
      changed({
        reorders: true,
        others: true,
        own: false,
        said: { completion: false, plan: false },
      });
    };

    const hear = ({ type, data }: MessageEvent<string>) => {
      lostUntil = 0;
      if (!page.data.live?.includes(type as ChangeType)) return;
      const others = data !== 'yours';
      changed({
        reorders: type !== 'completion' || !showsPlan(page.data),
        others,
        own: !others,
        said: {
          completion: others && type === 'completion',
          plan: others && (type === 'plan' || type === 'draft'),
        },
      });
    };

    /** Tries again later, or loads the page once more when it is gone, for the guard's answer. */
    const refused = async (stream: EventSource) => {
      const why = await refusal(url);
      // Another stream was opened meanwhile, or the reader left the page.
      if (stream !== source) return;
      if (why === 'busy') reconnecting = setTimeout(connect, minute);
      if (why === 'gone') {
        gone = true;
        const unheard = { completion: false, plan: false };
        changed({ reorders: true, others: true, own: true, said: unheard });
      }
    };

    let connectedBefore = false;
    const connect = () => {
      clearTimeout(reconnecting);
      source?.close();
      gone = false;
      source = new EventSource(url);
      source.onopen = () => {
        lostUntil = 0;
        // Whatever was announced while there was no stream is lost, so everything loads again (§3).
        // So it does the first time, for the moment since the page itself loaded: nobody is using
        // that page yet, so it holds nothing back for that but a form.
        const again = connectedBefore;
        const unheard = { completion: false, plan: false };
        changed({ reorders: again, others: again, own: again, said: unheard });
        connectedBefore = true;
      };
      for (const type of ['completion', 'plan', 'draft', 'household'] satisfies ChangeType[]) {
        source.addEventListener(type, hear);
      }
      source.onerror = () => {
        // The browser connects again by itself, unless it was refused.
        if (source?.readyState === EventSource.CLOSED) void refused(source);
      };
    };
    const disconnect = () => {
      clearTimeout(reconnecting);
      source?.close();
      source = undefined;
    };

    const listen = (type: string, heard: (event: Event) => void) => {
      document.addEventListener(type, heard, { capture: true, signal: listening.signal });
    };
    listen('visibilitychange', () => {
      clearTimeout(closing);
      if (document.hidden) {
        hiddenAt = Date.now();
        closing = setTimeout(disconnect, minute);
        // A phone may stop the page's timers with it, so the time counts, not the timer.
      } else if (!source || Date.now() - hiddenAt >= minute) {
        connect();
      }
    });
    // A load that found no connection, whoever asked for it, left the page as it was. While the browser
    // still thinks there is one, trying again at once would only fail again.
    listen(loadLost, () => {
      lost += 1;
      if (inTouch()) lostUntil = Date.now() + (lost === 1 ? soon : minute);
      const unheard = { completion: false, plan: false };
      changed({ reorders: true, others: true, own: true, said: unheard });
    });
    listen('input', ({ target }) => {
      entered.note(target);
      const form = target instanceof Element ? target.closest('form') : null;
      if (form && !edited.includes(form)) edited.push(form);
    });
    listen('submit', ({ target }) => {
      if (target instanceof Element) sent = target;
    });
    // A form that went through is emptied before its answer shows on the page.
    listen('reset', ({ target }) => {
      edited = edited.filter((form) => form !== target);
      entered.forget(target);
    });
    listen('pointerdown', () => (pressed = true));
    for (const type of ['pointerup', 'pointercancel']) {
      listen(type, () => {
        pressed = false;
      });
    }
    // Dragging ends the pointer's own events, though its button is still down.
    listen('dragstart', () => {
      pressed = false;
      dragging = true;
    });
    // Nor does `dragend` come when what was dragged left the page: the next move tells it is over.
    for (const type of ['dragend', 'pointermove']) {
      listen(type, () => {
        dragging = false;
      });
    }

    if (document.hidden) hiddenAt = Date.now() - minute;
    else connect();
    return () => {
      listening.abort();
      clearTimeout(closing);
      clearTimeout(looking);
      disconnect();
      dayTurned = () => {};
      waiting = false;
      said = '';
    };
  });

  // Each load says anew how long it takes. A page hidden longer than a minute loads as it is seen again.
  $effect(() => {
    const { nextDayIn } = page.data;
    if (nextDayIn === undefined) return;
    const turning = setTimeout(
      () => {
        dayTurned();
      },
      nextDayIn + Math.random() * minute,
    );
    return () => {
      clearTimeout(turning);
    };
  });

  return {
    /** Whether this page follows changes at all. */
    get on() {
      return url !== null;
    },
    get waiting() {
      return waiting;
    },
    get said() {
      return said;
    },
    /** Loads the page anew, as whoever fills something in chose to. */
    loadAnew: () => {
      // Not a reload, which sends a form again when the page came from one.
      location.assign(location.pathname + location.search);
    },
  };
}
