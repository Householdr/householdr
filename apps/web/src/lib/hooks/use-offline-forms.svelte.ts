import { afterNavigate } from '$app/navigation';
import type { Attachment } from 'svelte/attachments';

/** A form that wasn't sent, as there is no connection. */
export interface Stopped {
  /** What sent it: what has the focus in it, or else the button that was pressed. Null for neither. */
  by: Element | null;
}

/**
 * Brings what says that a form was stopped in view. Where the bar it is in stays in view by itself,
 * only what sent the form may have to move, clear of that bar (UI-7).
 */
export function showStopped({ by }: Stopped): Attachment<HTMLElement> {
  return (said) => {
    const bar = said.parentElement;
    const inView = bar !== null && getComputedStyle(bar).position === 'sticky';
    (inView ? by : said)?.scrollIntoView({ block: 'nearest' });
  };
}

/**
 * Brings what became of tasks ticked without a connection in view, or clears it of the focus (UI-7). It
 * comes by itself, so it never goes back to a focus that was scrolled away from (UI-12).
 */
export const showSaid = (said: HTMLElement) => {
  const { top = 0, bottom = 0 } = document.activeElement?.getBoundingClientRect() ?? {};
  const seen = bottom > 0 && top < window.innerHeight;
  showStopped({ by: seen ? document.activeElement : null })(said);
};

/**
 * Stops every POST form from being sent without a connection, which would take its page away with
 * what was entered on it (ADR-0019 §7). One that is sent whatever the browser thinks of the
 * connection says so with `data-send-anyway`: signing out, which must never be held back, and what
 * waits by itself. When the browser wrongly thinks there is a connection, or without JavaScript, a
 * form is sent as ever.
 */
export function useOfflineForms() {
  /** The last one stopped: another object for each, so that every attempt is told. */
  let stopped = $state.raw<Stopped | null>(null);

  $effect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    // On the window, so before the page, or anything else that follows its forms, hears of it.
    window.addEventListener(
      'submit',
      (event) => {
        if (navigator.onLine) return;
        const { target: form, submitter } = event;
        if (!(form instanceof HTMLFormElement)) return;
        // By attribute, as a field named `method` hides the form's own.
        if (form.getAttribute('method')?.toLowerCase() !== 'post') return;
        if (form.dataset['sendAnyway'] !== undefined) {
          // What was said was about another form.
          stopped = null;
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        const focused = document.activeElement;
        // Safari doesn't give a button the focus when it is pressed.
        stopped = { by: focused && form.contains(focused) ? focused : (submitter ?? form) };
      },
      { capture: true, signal },
    );
    window.addEventListener('online', () => (stopped = null), { signal });
    return () => {
      listening.abort();
    };
  });
  // What was entered stayed on the page it was on.
  afterNavigate(() => (stopped = null));

  return {
    /** The last form that was stopped, while there is still no connection. */
    get stopped() {
      return stopped;
    },
  };
}
