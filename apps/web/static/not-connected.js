// @ts-check
/* global caches, document, DOMParser, localStorage, navigator, window -- a script of the page's own */

// The reader's own tasks on the page without a connection, on a device that keeps them (ADR-0050 §4).
// This file is the same for everyone, and the service worker keeps it with the page. What it shows is
// in the browser's own storage, as `src/lib/kept-copy.ts` describes and `src/lib/kept-tasks.ts` writes:
// the forms and keys here are the same, which a test checks.

/**
 * @import { KeptCopy, StoredCopy, StoredTicked } from '../src/lib/kept-copy'
 * @typedef {StoredCopy & { copy: KeptCopy }} Shown
 * @typedef {KeptCopy['households'][number]} Part
 */

const form = 1;
const copyKey = 'householdr.tasks';
const tickedKey = 'householdr.ticked';
/** How far a clock may be set back by itself, as when it is set right, in milliseconds. */
const clockSlack = 5 * 60_000;

/** @type {(text: string) => { form?: unknown } | null} */
const parse = JSON.parse;

/**
 * What is stored under `key`: nothing when it is of another release's form, or storage is refused.
 * @param {string} key
 * @returns {unknown}
 */
function read(key) {
  try {
    const found = parse(localStorage.getItem(key) ?? 'null');
    return found?.form === form ? found : null;
  } catch {
    return null;
  }
}

/**
 * @param {string} key
 * @param {StoredCopy | StoredTicked} value
 */
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/**
 * The copy, without what is over: that is removed, but for the ids of what was ticked (§5).
 * @returns {Shown | null}
 */
function current() {
  const stored = /** @type {StoredCopy | null} */ (read(copyKey));
  if (!stored?.copy) return null;
  const { copy: kept } = stored;
  const age = Date.now() - stored.at;
  if (age < -clockSlack) return null;
  const all = kept.households;
  const households = all.filter(({ lasts }) => age < lasts);
  const over = age >= kept.lasts || (all.length > 0 && households.length === 0);
  if (over || households.length < all.length) {
    const copy = over ? null : { ...kept, households };
    write(copyKey, { ...stored, copy });
    return copy && { ...stored, copy };
  }
  return { ...stored, copy: kept };
}

/** @param {string} account */
const tickedBy = (account) => {
  const stored = /** @type {StoredTicked | null} */ (read(tickedKey));
  return stored?.account === account ? stored.ticked : [];
};

/**
 * Keeps that a task was ticked, or not any more; no time of it is stored. False when refused.
 * @param {Shown} stored
 * @param {Part} household
 * @param {string} occurrence
 * @param {boolean} on
 */
function keep(stored, household, occurrence, on) {
  const { account, at } = stored;
  // Another page may have removed the copy, as it signed out.
  const now = /** @type {StoredCopy | null} */ (read(copyKey));
  if (now?.account !== account) return false;
  const ticked = tickedBy(account).filter((one) => one.occurrence !== occurrence);
  if (on) ticked.push({ household: household.id, occurrence, ends: at + household.lasts });
  return write(tickedKey, { form, account, ticked });
}

/**
 * An element with `parts`: names and words go in as text only, never as HTML.
 * @param {string} name
 * @param {Record<string, string>} properties
 * @param {(Node | string)[]} parts
 */
function element(name, properties, ...parts) {
  const made = Object.assign(document.createElement(name), properties);
  made.append(...parts);
  return made;
}

/**
 * @param {Shown} stored
 * @param {Part} household
 * @param {Part['tasks'][number]} task
 * @param {Set<string>} ticked
 */
function line(stored, household, task, ticked) {
  const { words } = stored.copy;
  const id = `task-${task.id}`;
  const about = element('small', { id: `${id}-when` }, task.when);
  const name = element('span', { id: `${id}-name` }, task.name);
  if (task.done !== null) return element('li', {}, name, about, element('small', {}, task.done));
  const box = document.createElement('input');
  Object.assign(box, { type: 'checkbox', id, checked: ticked.has(task.id) });
  // By its day too, as a daily task is there more than once.
  box.setAttribute('aria-labelledby', `${id}-name ${id}-when`);
  box.setAttribute('aria-describedby', `${id}-state`);
  const state = element('small', { id: `${id}-state` });
  state.setAttribute('role', 'status');
  state.textContent = box.checked ? words.notSent : '';
  box.addEventListener('change', () => {
    const kept = keep(stored, household, task.id, box.checked);
    if (!kept) box.checked = !box.checked;
    state.textContent = kept ? (box.checked ? words.notSent : '') : words.notKept;
  });
  return element('li', {}, element('label', {}, box, name), about, state);
}

/**
 * Has the page speak the language of the copy. Until the app is closed, the service worker gives the
 * page of the language before, while the one that comes after it has kept this page already.
 * @param {string} language
 */
async function speak(language) {
  if (language === document.documentElement.lang || !('caches' in window)) return;
  const kept = await caches.match(`/not-connected.${language}.html`);
  if (!kept) return;
  const page = new DOMParser().parseFromString(await kept.text(), 'text/html');
  // Of another release, it may not have what is filled in below.
  if (!page.querySelector('main #tasks')) return;
  document.documentElement.lang = language;
  document.title = page.title;
  document.querySelector('main')?.replaceWith(...page.querySelectorAll('main'));
}

const language = current()?.copy.language;
// When storage is refused, the page stays as it is.
if (language) await speak(language).catch(() => undefined);

const section = /** @type {HTMLElement} */ (document.getElementById('tasks'));
const offer = /** @type {HTMLElement} */ (document.getElementById('offer'));
const old = /** @type {HTMLElement} */ (document.getElementById('old'));
const waiting = /** @type {HTMLElement} */ (document.getElementById('waiting'));
const waitingWords = waiting.textContent;

/**
 * A household's tasks in the order of the day it is now, by how long ago the copy was made.
 * @param {Shown} stored
 * @param {Part} household
 */
const orderOf = ({ at }, { days }) =>
  (days.findLast(({ from }) => from <= Date.now() - at) ?? days[0])?.order ?? [];

/** What the page shows of which households, and in what order; empty without a copy. */
let shown = '';
/** @param {Shown | null} stored */
const shows = (stored) =>
  JSON.stringify(stored?.copy.households.map((one) => [one.id, orderOf(stored, one)]) ?? '');

function show() {
  const stored = current();
  shown = shows(stored);
  // What was open and had the focus is so again, as another tab can change what is stored.
  const focused = document.activeElement?.id;
  const opened = new Set(Array.from(section.querySelectorAll('details[open]'), ({ id }) => id));
  section.hidden = !stored;
  section.replaceChildren();
  // The worker's address says whether tasks can be kept, as this page can't ask (CODE-20).
  const scriptURL = navigator.serviceWorker.controller?.scriptURL;
  const offered = Boolean(scriptURL && new URL(scriptURL).searchParams.has('tasks'));
  // This device keeps tasks but has none to show: too old, not here yet, or the clock is wrong.
  const keeps = read(copyKey) !== null;
  offer.hidden = !offered || keeps;
  old.hidden = !keeps || Boolean(stored);
  const left = /** @type {StoredTicked | null} */ (read(tickedKey))?.ticked.length ?? 0;
  waiting.hidden = left === 0 || Boolean(stored);
  waiting.textContent = waitingWords.replace('{count}', String(left));
  if (!stored) return;
  const { copy, account } = stored;
  const ticked = new Set(tickedBy(account).map(({ occurrence }) => occurrence));
  section.lang = copy.language;
  section.append(element('h2', {}, copy.words.title));
  if (copy.households.length === 0) return;
  const open = copy.households.some(({ tasks }) => tasks.some(({ done }) => !done));
  if (open) section.append(element('p', {}, copy.words.hint));
  for (const household of copy.households) {
    const list =
      household.tasks.length > 0
        ? element(
            'ul',
            {},
            ...orderOf(stored, household).flatMap((index) => {
              const task = household.tasks[index];
              return task ? [line(stored, household, task, ticked)] : [];
            }),
          )
        : element('p', {}, copy.words.none);
    // Each household apart, folded under its name, so that one doesn't show the other's (§2).
    if (household.name === null) {
      section.append(list);
      continue;
    }
    const id = `household-${household.id}`;
    const summary = element('summary', { id: `${id}-name` }, household.name);
    const part = element('details', { id }, summary, list);
    part.toggleAttribute('open', opened.has(id));
    section.append(part);
  }
  if (focused) document.getElementById(focused)?.focus();
}

show();
// Another page signed out or ticked something, or this one was left open until another day.
window.addEventListener('storage', show);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && shown !== shows(current())) show();
});
