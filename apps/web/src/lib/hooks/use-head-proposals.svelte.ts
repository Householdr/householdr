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
  steppedDown: boolean;
  form: { proposal?: Answered; withdrawn?: string } | null;
}

/**
 * What the household's page says after a proposal as head was made, withdrawn or answered, or a
 * head stepped down (CODE-9; ADR-0010 §3, ADR-0018 §4, clarifications). `nameOf` names a member.
 */
export function useHeadProposals(data: () => HeadProposalsData, nameOf: (id: string) => string) {
  const status = $derived.by(() => {
    const { form, proposed, steppedDown } = data();
    if (form?.proposal) return answers[form.proposal]();
    if (form?.withdrawn) return m['household.head-withdrawn']({ name: nameOf(form.withdrawn) });
    if (form) return '';
    if (proposed) return m['household.head-asked']();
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
