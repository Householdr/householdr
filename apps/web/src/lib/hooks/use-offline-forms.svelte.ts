import { page } from '$app/state';

/**
 * Whether sending `form` leads back to its own page, so that stopping it keeps what was entered
 * there. One that is sent whatever the browser thinks of the connection says so with
 * `data-send-anyway`: signing out, which must never be held back, and what waits by itself.
 */
function staysHere(form: HTMLFormElement, submitter: HTMLElement | null) {
  if (form.dataset['sendAnyway'] !== undefined) return false;
  if (form.getAttribute('method')?.toLowerCase() !== 'post') return false;
  // By attribute, as a field named `action` hides the form's own.
  const action = submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? '';
  return new URL(action, location.href).pathname === location.pathname;
}

/**
 * Stops a form from being sent without a connection, which would take its page away with what was
 * entered on it (ADR-0019 §7). When the browser wrongly thinks there is a connection, or without
 * JavaScript, a form is sent as ever.
 */
export function useOfflineForms() {
  let stopped = $state(false);

  $effect(() => {
    const listening = new AbortController();
    const { signal } = listening;
    // On the window, so before the page, or anything else that follows its forms, hears of it.
    window.addEventListener(
      'submit',
      (event) => {
        if (navigator.onLine || !page.data.flags['offline-completions']) return;
        const { target: form, submitter } = event;
        if (!(form instanceof HTMLFormElement) || !staysHere(form, submitter)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        stopped = true;
      },
      { capture: true, signal },
    );
    window.addEventListener('online', () => (stopped = false), { signal });
    return () => {
      listening.abort();
    };
  });

  return {
    /** Whether a form was stopped, and there is still no connection. */
    get stopped() {
      return stopped;
    },
  };
}
