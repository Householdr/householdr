/** A control of a form that someone enters something in. */
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const isControl = (target: EventTarget | null): target is Control =>
  (target instanceof HTMLInputElement && target.type !== 'file') ||
  target instanceof HTMLSelectElement ||
  target instanceof HTMLTextAreaElement;

/** Tells whoever listens to `control`, such as a `bind:`, that it changed. */
const tell = (control: Control) => {
  for (const type of ['input', 'change']) {
    control.dispatchEvent(new Event(type, { bubbles: true }));
  }
};

/** What puts back what `control` holds now. */
function holding(control: Control): () => void {
  if (control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)) {
    const { checked } = control;
    return () => {
      if (control.checked === checked) return;
      control.checked = checked;
      tell(control);
    };
  }
  const { value } = control;
  return () => {
    if (control.value === value) return;
    control.value = value;
    tell(control);
  };
}

/**
 * Keeps what someone enters while the page loads again, as the load may put the loaded values back
 * over it (ADR-0019 §4): `note` each `input` event's target, then `putBack` once it has loaded.
 */
export function keepEntered() {
  const kept = new Map<Control, () => void>();
  return {
    note: (target: EventTarget | null) => {
      if (isControl(target)) kept.set(target, holding(target));
    },
    putBack: () => {
      const all = [...kept.values()];
      kept.clear();
      for (const putBack of all) putBack();
    },
  };
}
