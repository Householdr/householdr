import type { SubmitFunction } from '$app/forms';
import { listOf } from '#lib/intl.js';
import { memberNames, type Named } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';

/** What to choose from, in words. */
interface Choice {
  value: string;
  label: string;
  /** The day in it, where the page has one: a long name can leave no room for it. */
  day?: string;
}

/** What the last form came to. */
interface Outcome {
  done?: boolean;
  problem?: 'no-doers' | 'already-done' | 'not-for-them' | 'not-next' | 'not-offered';
  /** Who did it already. */
  doers?: Named[];
  /** Whom the task's rules keep it from. */
  members?: string[];
  /** What was chosen, to change it from there. */
  chosen?: string;
  ticked?: string[];
}

/** The id of the group of boxes that says who did it. */
const who = 'who';

/** The words of a page's own. */
interface Words {
  /** That it is done. */
  done: () => string;
  /** That what was chosen can't be marked done any more. */
  gone: () => string;
}

/**
 * What the pages where work beside this week's plan is marked done, ahead or extra, need besides
 * their data (CODE-9): what to choose from, who can have done it, and what the last form came to.
 */
export function useWorkDone(
  data: () => {
    locale: string;
    you: string;
    members: { id: string; name: string }[];
  },
  choices: () => Choice[],
  outcome: () => Outcome | null | undefined,
  words: Words,
) {
  const nameOf = ({ id, name }: { id: string; name: string }) =>
    id === data().you ? m['household.you']({ name }) : name;

  /** Why the last form didn't go through, in words (CODE-13). */
  const problem = $derived.by(() => {
    const last = outcome();
    const { you, locale, members } = data();
    const said = (message: string, fields: { id: string; problem: string }[] = []) => ({
      message,
      fields,
    });
    switch (last?.problem) {
      case undefined:
        return null;
      case 'no-doers':
        return said(m['work.no-doers'](), [{ id: who, problem: m['plan.no-doers']() }]);
      case 'already-done':
        return said(
          m['work.already-done']({ doers: memberNames(last.doers ?? [], { you, locale }) }),
        );
      case 'not-for-them': {
        const names = members.filter(({ id }) => last.members?.includes(id)).map(nameOf);
        return said(m['work.not-for']({ names: listOf(names, locale) }));
      }
      case 'not-next':
      case 'not-offered':
        return said(words.gone());
    }
  });

  let picked = $state<string | null>();
  /** What the form opens with. It stays that, whatever becomes the first later. */
  const first = choices()[0]?.value;
  /**
   * What is chosen: the reader's choice, or what the last form chose, while it can still be marked
   * done. Otherwise nothing is, also once it is done: another task in its place could be marked done
   * by mistake.
   */
  const chosen = $derived.by(() => {
    const last = outcome();
    const kept = picked ?? (last ? last.chosen : first);
    return choices().some(({ value }) => value === kept) ? kept : '';
  });

  return {
    who,
    /** The tasks to choose from. */
    get choices() {
      return choices();
    },
    get chosen() {
      return chosen;
    },
    set chosen(value: string | null | undefined) {
      picked = value;
    },
    /** Who can have done it: the reader, unless they said otherwise. */
    get people() {
      const { members, you } = data();
      const last = outcome();
      const ticked = last?.ticked ?? (last?.problem === 'no-doers' ? [] : [you]);
      return members.map((member) => ({
        id: member.id,
        name: nameOf(member),
        checked: ticked.includes(member.id),
      }));
    },
    get problem() {
      return problem;
    },
    /** What the last form did (UI-12). */
    get status() {
      return outcome()?.done ? words.done() : '';
    },
    /** Sends the form. The list then shows what can be done now, also when it didn't go through. */
    send: (() =>
      async ({ update, result }) => {
        // What was chosen stays there to change, unless it is done.
        const done = result.type === 'success';
        await update({ refreshAll: true, reset: done });
        if (done) picked = undefined;
      }) satisfies SubmitFunction,
  };
}

export type WorkDone = ReturnType<typeof useWorkDone>;
