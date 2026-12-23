import type { SubmitFunction } from '$app/forms';
import { refreshAll } from '$app/navigation';
import { dayText } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import type { FormerHousehold } from '@householdr/application';
import { tick } from 'svelte';

/** What the form action says of a choice sent: saved without a problem, or why it wasn't. */
interface Sent {
  /** The former membership it was for. */
  member: string | null;
  shownAs: string | null;
  problem: 'invalid' | 'not-found' | 'conflict' | null;
  /** After a conflict, the choice saved from the other device. */
  now: string | null;
}

const problems = {
  invalid: m['leave.invalid'],
  'not-found': m['account.former-gone'],
  conflict: m['account.former-conflict'],
};

/**
 * What the account page needs to list the households the account has left, each with how its
 * history shows the person (ADR-0018 §2, clarifications): the choices, what was sent when it wasn't
 * saved (UI-10), and what the last attempt came to, in words (CODE-13).
 */
export function useFormerHouseholds(
  data: () => { formerHouseholds: FormerHousehold[]; locale: string },
  sent: () => Sent | undefined,
) {
  const households = $derived(
    data().formerHouseholds.map(({ householdId, member, household, name, ...former }) => {
      const last = sent();
      const chosen =
        last?.member === member && last.problem !== null ? last.shownAs : former.shownAs;
      return {
        householdId,
        member,
        version: former.version,
        /** Of one that is closed there is nothing to choose, only this to say. */
        closed: former.closed ? m['account.former-closed']({ household }) : undefined,
        legend: m['account.former-legend']({ household }),
        until: m['account.former-until']({ day: dayText(former.leftOn, data().locale) }),
        save: m['account.former-save']({ household }),
        options: [
          { value: 'former member', label: m['leave.as-former']() },
          { value: 'name', label: m['leave.as-name']({ name }) },
        ].map((option) => ({ ...option, checked: option.value === chosen })),
      };
    }),
  );
  /** How the household of the last choice shows the person when that is `shownAs`, in words. */
  const shows = (shownAs: string | null) => {
    const former = data().formerHouseholds.find(({ member }) => member === sent()?.member);
    if (!former || shownAs === null) return '';
    const { household } = former;
    return shownAs === 'name'
      ? m['account.former-shows-name']({ household })
      : m['account.former-shows-former']({ household });
  };
  const saved = $derived.by(() => {
    const last = sent();
    return last?.problem === null ? shows(last.shownAs) : '';
  });
  const now = $derived(shows(sent()?.now ?? null));
  const problem = $derived.by(() => {
    const code = sent()?.problem;
    return code ? problems[code]() : undefined;
  });

  return {
    get households() {
      return households;
    },
    /** What was saved, for the status; empty when nothing was. */
    get saved() {
      return saved;
    },
    /** After a conflict, what is saved now; empty otherwise. */
    get now() {
      return now;
    },
    /** Why the last choice wasn't saved, if it wasn't. */
    get problem() {
      return problem;
    },
    /**
     * Sends a choice, which stays as made rather than going back to the one the page loaded with.
     * Once it is saved, the focus stays on its button, which SvelteKit would take it from (UI-7).
     * After a refusal the list is loaded again, as it is without JavaScript: at the version now, or
     * without a household that is gone; the error summary takes the focus.
     */
    save: (({ submitter }) =>
      async ({ result, update }) => {
        await update({ reset: false });
        if (result.type === 'failure') await refreshAll();
        await tick();
        if (result.type === 'success') submitter?.focus();
      }) satisfies SubmitFunction,
  };
}
