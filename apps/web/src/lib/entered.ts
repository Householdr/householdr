import { flushSync } from 'svelte';

/** A control of a form that someone enters something in. */
export type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export const isControl = (target: EventTarget | null): target is Control =>
  (target instanceof HTMLInputElement && target.type !== 'file') ||
  target instanceof HTMLSelectElement ||
  target instanceof HTMLTextAreaElement;

/** Tells whoever listens to `control`, such as a `bind:`, that it holds something else. */
export function tell(control: Control) {
  for (const type of ['input', 'change']) control.dispatchEvent(new Event(type, { bubbles: true }));
  flushSync();
}

/** What `control` holds now: whether it still does, and what puts it back. */
function holding(control: Control) {
  if (control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)) {
    const { checked } = control;
    return {
      holds: () => control.checked === checked,
      putBack: () => {
        control.checked = checked;
      },
    };
  }
  const { value } = control;
  // Another choice may have taken it away since, as a country does with the time zones of others.
  const offered = () =>
    !(control instanceof HTMLSelectElement) ||
    [...control.options].some((option) => option.value === value);
  return {
    holds: () => control.value === value || !offered(),
    putBack: () => {
      control.value = value;
    },
  };
}

/**
 * Keeps what someone enters while the page loads again, as the load may put the loaded values back
 * over it (ADR-0019 §4): `note` each `input` event's target, `forget` a form that is reset, and
 * `putBack` once it has loaded.
 */
export function keepEntered() {
  const kept = new Map<Control, ReturnType<typeof holding>>();
  return {
    note: (target: EventTarget | null) => {
      if (!isControl(target)) return;
      // Last again, as one may change another: a country chooses its time zone.
      kept.delete(target);
      kept.set(target, holding(target));
    },
    forget: (form: EventTarget | null) => {
      for (const control of kept.keys()) if (control.form === form) kept.delete(control);
    },
    putBack: () => {
      const all = [...kept];
      kept.clear();
      if (all.every(([, { holds }]) => holds())) return;
      // All of it, in the order it was entered.
      for (const [control, { holds, putBack }] of all) {
        if (!holds()) putBack();
        tell(control);
      }
    },
  };
}
