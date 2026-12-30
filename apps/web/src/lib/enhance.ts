// eslint-disable-next-line no-restricted-imports -- the one place that wraps it, for every form
import { enhance as sendInPlace, type SubmitFunction } from '$app/forms';
import { pageStatusId } from '#lib/page-status.js';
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
 * starts at its top, as ever. Nothing gets the focus when nothing had it. What `first` finds
 * afterwards goes before `from`.
 */
export async function keepingFocus(
  from: Element | null,
  act: () => unknown,
  first?: () => Element | null,
) {
  const { pathname } = location;
  const within: Element[] = [];
  for (let part = from?.parentElement; part; part = part.parentElement) within.push(part);
  await act();
  await tick();
  if (location.pathname !== pathname || from === document.body) return;
  for (const target of [first?.() ?? null, from, ...within.map(headingOf)]) {
    if (document.activeElement !== document.body) return;
    if (!(target instanceof HTMLElement)) continue;
    if (target !== from) target.tabIndex = -1;
    target.focus();
  }
}

/** What had the focus when a form was sent: not always something in it, as when a task is dragged. */
const focusedAt = new WeakMap<Element, Element | null>();

/**
 * Whether nobody has gone on elsewhere on the page from `from`: nothing outside it has the focus, or
 * what had it already when `from`, a form, was sent.
 */
export function staysAt(from: Element | null) {
  const focused = document.activeElement;
  if (!focused || focused === document.body || !from) return true;
  return from.contains(focused) || focused === focusedAt.get(from);
}

/**
 * Moves the focus to `target` once something is done, for what it leaves or shows next (UI-7). It stays
 * where it is when someone has gone on elsewhere on the page meanwhile, such as to the menu or another
 * field; `from` is what they did it with.
 */
export function moveFocus(from: Element | null, target: HTMLElement | null | undefined) {
  if (staysAt(from)) target?.focus();
}

/** What the page's header says became of what was sent, if it says anything. */
const pageStatus = () => {
  const status = document.getElementById(pageStatusId);
  return status?.textContent.trim() ? status : null;
};

/** What a form's action gives back. */
type Data = Record<string, unknown> | undefined;

/**
 * SvelteKit's `enhance`, for every form of the app (CODE-9). After a form went through, SvelteKit
 * moves the focus to the top of the page, as if it was another one; this keeps it where it was
 * (UI-7), or takes it to what the page's header says became of it, which may be out of view (UI-12). A
 * form whose focus belongs elsewhere moves it in its own `submit`, which goes first, with `moveFocus`.
 */
export function enhance<Success extends Data, Failure extends Data>(
  form: HTMLFormElement,
  submit?: SubmitFunction<Success, Failure>,
) {
  return sendInPlace<Success, Failure>(form, async (input) => {
    focusedAt.set(form, document.activeElement);
    const after = await submit?.(input);
    return async (answer) => {
      const focused = document.activeElement;
      // Someone may have gone on elsewhere on the page while the form was on its way.
      const elsewhere = !staysAt(form);
      const from = (elsewhere ? focused : null) ?? input.submitter ?? form;
      const said = answer.result.type === 'success' && !elsewhere ? pageStatus : undefined;
      // They have it back as soon as the page is updated, before `submit` would move it.
      const update: typeof answer.update = (options) =>
        elsewhere ? keepingFocus(focused, () => answer.update(options)) : answer.update(options);
      await keepingFocus(from, () => (after ? after({ ...answer, update }) : update()), said);
    };
  });
}
