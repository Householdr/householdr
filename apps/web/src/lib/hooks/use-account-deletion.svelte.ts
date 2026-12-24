import type { SubmitFunction } from '$app/forms';
import { m } from '#lib/paraglide/messages.js';

/** Why the account wasn't deleted, from the form action's error code. */
type DeletionProblem = 'invalid' | 'changed';

const problems: Record<DeletionProblem, () => string> = {
  invalid: m['account-deletion.invalid'],
  changed: m['account-deletion.changed'],
};

/** What the page to delete the account needs from its data. */
interface DeletionData {
  households: { household: string; closes: boolean; agreed: boolean; nextHead: string | null }[];
  profiles: { household: string | null; unguarded: boolean }[];
  children: { name: string | null; household: string | null }[];
}

/**
 * What the page to delete the account needs besides its data (CODE-9): what happens to each of the
 * account's households and to the children it guards, in words (ADR-0010 §10, clarification); the
 * one choice of how all those households' histories show the person, "Former member" to begin with;
 * and why it wasn't deleted (CODE-13).
 */
export function useAccountDeletion(data: () => DeletionData) {
  const households = $derived(
    data().households.map(({ household, closes, agreed, nextHead }) => {
      if (closes) return m['account-deletion.closes']({ household });
      if (agreed) return m['account-deletion.agreed']({ household });
      if (nextHead !== null) return m['account-deletion.passes']({ household, name: nextHead });
      return m['account-deletion.leaves']({ household });
    }),
  );
  // A child sees each of their own households.
  const profiles = $derived(
    data().profiles.flatMap(({ household, unguarded }) =>
      household === null
        ? []
        : [
            m['account-deletion.profile-stays']({ household }),
            ...(unguarded ? [m['account-deletion.profile-unguarded']({ household })] : []),
          ],
    ),
  );
  const children = $derived([
    ...data().children.flatMap(({ name, household }) => {
      if (name === null) return [];
      if (household === null) return [m['account-deletion.unguarded-account']({ name })];
      return [m['account-deletion.unguarded']({ name, household })];
    }),
    // Once, however many: nothing of a household they aren't in is theirs to see (ADR-0018 §6).
    ...(data().children.some(({ name }) => name === null)
      ? [m['account-deletion.unguarded-elsewhere']()]
      : []),
  ]);
  const options = [
    { value: 'former member', label: m['leave.as-former']() },
    { value: 'name', label: m['account-deletion.as-name']() },
  ];

  let sending = false;

  return {
    /** What happens to each household the account is in. */
    get households() {
      return households;
    },
    /** What happens to a child's profile in each household. */
    get profiles() {
      return profiles;
    },
    /** Whether the head role of one of them passes to someone. */
    get passes() {
      return data().households.some(({ nextHead }) => nextHead !== null);
    },
    /**
     * Whether any household goes on without them: only then is there a history others see, which
     * the page asks how it shows them.
     */
    get goesOn() {
      return data().households.some(({ closes }) => !closes);
    },
    /** A warning for each child left without a guardian. */
    get children() {
      return children;
    },
    options,
    /**
     * Sends the form. A refusal shows with the page loaded again, as it does without JavaScript:
     * what deleting does may have just changed. Pressed again meanwhile, it sends nothing.
     */
    send: (({ cancel }) => {
      if (sending) {
        cancel();
        return;
      }
      sending = true;
      return async ({ update }) => {
        try {
          await update({ refreshAll: true });
        } finally {
          sending = false;
        }
      };
    }) satisfies SubmitFunction,
    /** A refusal in words; `last` when deleting goes through next time, whatever changes. */
    problem: (code: DeletionProblem, last: boolean) =>
      code === 'changed' && last ? m['account-deletion.changed-last']() : problems[code](),
  };
}
