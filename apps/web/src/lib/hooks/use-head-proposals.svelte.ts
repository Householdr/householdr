import type { SubmitFunction } from '$app/forms';
import { m } from '#lib/paraglide/messages.js';

/** What answering a proposal did, or why it didn't, from the form action. */
type Answered = 'accepted' | 'declined' | 'gone' | 'two-factors' | 'invalid';

const answers: Record<Answered, () => string> = {
  accepted: m['household.accepted-head'],
  declined: m['household.kept-role'],
  gone: m['household.proposal-gone'],
  'two-factors': m['household.asked-two-factors'],
  // Only a changed form sends that: it asks nothing any more either.
  invalid: m['household.proposal-gone'],
};

/** What the household's page needs of its data for proposals as head. */
interface HeadProposalsData {
  proposed: boolean;
  answered: boolean;
  steppedDown: boolean;
  form: { proposal?: Answered } | null;
}

/**
 * What the household's page says after a proposal as head was answered, or a head stepped down
 * or asked who takes over, or withdrew a question too late (CODE-9; ADR-0010 §3, ADR-0018 §4, clarifications).
 */
export function useHeadProposals(data: () => HeadProposalsData) {
  const status = $derived.by(() => {
    const { form, proposed, answered, steppedDown } = data();
    if (form?.proposal) return answers[form.proposal]();
    if (form) return '';
    if (proposed) return m['household.head-asked']();
    if (answered) return m['guardian-requests.gone']();
    return steppedDown ? m['household.stepped-down']() : '';
  });
  return {
    get status() {
      return status;
    },
    /** Sends an answer. A refusal shows with the page loaded again: what it asks has changed. */
    send: (() =>
      ({ update }) =>
        update({ refreshAll: true })) satisfies SubmitFunction,
  };
}
