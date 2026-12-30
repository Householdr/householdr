import { onMount, tick } from 'svelte';
import { isControl, tell, type Control } from '#lib/entered.js';

/** What the browser keeps it under, for this tab only. */
const place = 'householdr:typed';

/** A step that a page is at, which it can tell and come back to. */
interface Step {
  /** Where it is, or null at the start. */
  at: () => string | null;
  goTo: (at: string) => void;
}
const steps = new Map<string, Step>();

/** What was on the page at `path`: the steps it was at, and what its fields had, by their ids. */
interface Kept {
  path: string;
  steps: [string, string][];
  fields: [string, string | boolean][];
}

/** What a browser fills in for a password or a code. */
const secret = /password|one-time-code/;
/** The names of the fields that hold a language. */
const holdsLanguage = /language$/i;

/**
 * The fields to keep: never a password or a code, nor what the page filled in itself. The languages
 * someone can choose for their account or household start with the one they choose now (ADR-0016 §2).
 */
const mayKeep = (field: Control) =>
  field.id !== '' &&
  !['password', 'hidden'].includes(field.type) &&
  !secret.test(field.autocomplete) &&
  !holdsLanguage.test(field.name) &&
  !field.matches(':disabled, [readonly]');

const isTicked = (field: Control): field is HTMLInputElement =>
  field instanceof HTMLInputElement && ['checkbox', 'radio'].includes(field.type);

/** Tells `keepTyped` which step of the page someone is at, and goes back to it after (ADR-0016 §2). */
export function keepStep(id: string, step: Step) {
  onMount(() => {
    steps.set(id, step);
    return () => steps.delete(id);
  });
}

/**
 * Keeps what was typed on this page while it comes anew in another language, which its scripts are
 * loaded for (ADR-0016 §2). It stays in this tab, never in an address or a cookie, and only until the
 * page is back. Without JavaScript nothing is kept.
 */
export function keepTyped() {
  const fields = [...document.querySelectorAll('main :is(input, select, textarea)')]
    .filter(isControl)
    .filter(mayKeep);
  const kept: Kept = {
    path: location.pathname,
    steps: [...steps].flatMap(([id, { at }]) => {
      const now = at();
      return now === null ? [] : [[id, now]];
    }),
    fields: fields.map((field) => [field.id, isTicked(field) ? field.checked : field.value]),
  };
  try {
    sessionStorage.setItem(place, JSON.stringify(kept));
  } catch {
    // A browser that keeps nothing: the page comes back empty.
  }
}

/** Takes what `keepTyped` kept, so that nothing of it stays. */
function takeKept() {
  try {
    const kept = sessionStorage.getItem(place);
    sessionStorage.removeItem(place);
    return kept === null ? null : (JSON.parse(kept) as Kept);
  } catch {
    return null;
  }
}

/** Puts back what `keepTyped` kept, on the same page, in the order of its fields. */
export async function putBackTyped() {
  const kept = takeKept();
  if (kept?.path !== location.pathname) return;
  for (const [id, at] of kept.steps) steps.get(id)?.goTo(at);
  await tick();
  for (const [id, had] of kept.fields) {
    // One at a time, as one may change another: a country chooses its time zone.
    const field = document.getElementById(id);
    if (!isControl(field) || !mayKeep(field)) continue;
    if (isTicked(field)) {
      if (field.checked === had) continue;
      field.checked = had === true;
    } else {
      if (field.value === had) continue;
      field.value = String(had);
    }
    tell(field);
  }
}
