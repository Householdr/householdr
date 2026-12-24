import type { SubmitFunction } from '$app/forms';
import { listOf } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** What the page to delete the household needs from its data. */
interface HouseholdDeletionData {
  locale: string;
  agreed: boolean;
  /** The other heads who haven't agreed, by name. */
  waitsFor: string[];
  /** What agreeing would do. */
  step: 'start' | 'start-closes' | 'confirm' | 'confirm-closes';
}

/** The button that agrees, by what that does. */
const submits: Record<HouseholdDeletionData['step'], () => string> = {
  start: m['household-deletion.start'],
  'start-closes': m['household-deletion.start-closes'],
  confirm: m['household-deletion.confirm'],
  'confirm-closes': m['household-deletion.confirm-closes'],
};

/**
 * What the page to delete the household needs besides its data (CODE-9; ADR-0012 §6, clarification):
 * whom it still waits for, or that it closes at once, and what the button does.
 */
export function useHouseholdDeletion(data: () => HouseholdDeletionData) {
  const when = $derived.by(() => {
    const { agreed, waitsFor, step, locale } = data();
    const heads = listOf(waitsFor, locale);
    if (agreed) return m['household-deletion.waits']({ heads });
    if (step === 'start-closes') return m['household-deletion.only-head']();
    if (step === 'confirm-closes') return m['household-deletion.last-to-agree']();
    return step === 'start'
      ? m['household-deletion.others']({ heads })
      : m['household-deletion.asked']({ heads });
  });
  return {
    /** When the household closes. */
    get when() {
      return when;
    },
    /** What the button that agrees says. */
    get submit() {
      return submits[data().step]();
    },
    /** Sends a form. A refusal shows with the page loaded again, as it does without JavaScript. */
    send: (() =>
      ({ update }) =>
        update({ refreshAll: true })) satisfies SubmitFunction,
  };
}
