// eslint-disable-next-line no-restricted-imports -- the one place that wraps it, for every form
import { enhance as sendInPlace, type SubmitFunction } from '$app/forms';
import { tick } from 'svelte';

/**
 * The heading of `part`, a part of the page. One that left while the page loaded, and came back to say
 * what was done, is another element with the same name.
 */
const headingOf = (part: Element) =>
  part.isConnected
    ? part.querySelector('h1, h2, h3')
    : document.getElementById(part.getAttribute('aria-labelledby') ?? '');

/**
 * Gives the focus back to `from` once what it did took it away: to `from` itself, or, when it is
 * gone or can't have it, to the heading of the nearest part of the page it was in (UI-7). `act` is
 * what it does. Whatever took the focus itself, such as an error summary, keeps it, and another page
 * starts at its top, as ever. Nothing gets the focus when nothing had it.
 */
export async function keepingFocus(from: Element | null, act: () => unknown) {
  const { pathname } = location;
  const within: Element[] = [];
  for (let part = from?.parentElement; part; part = part.parentElement) within.push(part);
  await act();
  await tick();
  if (location.pathname !== pathname || from === document.body) return;
  for (const target of [from, ...within.map(headingOf)]) {
    if (document.activeElement !== document.body) return;
    if (!(target instanceof HTMLElement)) continue;
    if (target !== from) target.tabIndex = -1;
    target.focus();
  }
}

/** What a form's action gives back. */
type Data = Record<string, unknown> | undefined;

/**
 * SvelteKit's `enhance`, for every form of the app (CODE-9). After a form went through, SvelteKit
 * moves the focus to the top of the page, as if it was another one; this keeps it where it was
 * (UI-7). A form whose focus belongs elsewhere moves it in its own `submit`, which goes first.
 */
export function enhance<Success extends Data, Failure extends Data>(
  form: HTMLFormElement,
  submit?: SubmitFunction<Success, Failure>,
) {
  return sendInPlace<Success, Failure>(form, async (input) => {
    const after = await submit?.(input);
    return async (answer) => {
      const focused = document.activeElement;
      // Someone may have gone on elsewhere on the page while the form was on its way.
      const elsewhere = focused !== document.body && !form.contains(focused);
      const from = (elsewhere ? focused : null) ?? input.submitter ?? form;
      await keepingFocus(from, () => (after ? after(answer) : answer.update()));
    };
  });
}
