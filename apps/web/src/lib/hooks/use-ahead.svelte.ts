import type { SubmitFunction } from '$app/forms';
import { fullDay, listOf } from '#lib/intl.js';
import { memberNames, type Named } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';

/** What the last form came to. */
interface Outcome {
  done?: boolean;
  problem?: 'no-doers' | 'already-done' | 'not-for-them' | 'not-next';
  /** Who did it already. */
  doers?: Named[];
  /** Whom the task's rules keep it from. */
  members?: string[];
  /** What was chosen, to change it from there. */
  time?: string;
  ticked?: string[];
}

/** The id of the group of boxes that says who did it. */
const who = 'who';

/**
 * What the page where a task of a later week is marked done needs besides its data (CODE-9): the
 * tasks with their days in words in `locale` (ADR-0008 §6), who can have done it, and what the last
 * form came to.
 */
export function useAhead(
  data: () => {
    locale: string;
    you: string;
    tasks: { id: string; name: string; date: string }[];
    members: { id: string; name: string }[];
  },
  outcome: () => Outcome | null | undefined,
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
        return said(m['ahead.no-doers'](), [{ id: who, problem: m['plan.no-doers']() }]);
      case 'already-done':
        return said(
          m['ahead.already-done']({ doers: memberNames(last.doers ?? [], { you, locale }) }),
        );
      case 'not-for-them': {
        const names = members.filter(({ id }) => last.members?.includes(id)).map(nameOf);
        return said(m['ahead.not-for']({ names: listOf(names, locale) }));
      }
      case 'not-next':
        return said(m['ahead.not-next']());
    }
  });

  return {
    who,
    /** The tasks to choose from, each with the day of its next time. */
    get times() {
      const { tasks, locale } = data();
      return tasks.map(({ id, name, date }) => {
        const value = `${id}@${date}`;
        return {
          value,
          label: m['ahead.time']({ task: name, day: fullDay(date, locale) }),
          selected: value === outcome()?.time,
        };
      });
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
      return outcome()?.done ? m['ahead.done']() : '';
    },
    /** Sends the form. The list then shows what can be done now, also when it didn't go through. */
    send: (() =>
      ({ update, result }) =>
        // What was chosen stays there to change, unless it is done.
        update({ refreshAll: true, reset: result.type === 'success' })) satisfies SubmitFunction,
  };
}
