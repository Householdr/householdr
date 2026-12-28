import type { SubmitFunction } from '$app/forms';
import { listOf, weekDay } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { pastDayWords } from '#lib/past-day.js';
import type { PastDay } from '@householdr/application';

/** What a child did that waits, as page data. */
interface WaitingData {
  id: string;
  task: string;
  /** `YYYY-MM-DD`. */
  day: string;
  when: PastDay;
  /** Who did it: no id or name for one shown as a former member (ADR-0012 §6). */
  doers: { id: string | null; name: string | null }[];
  mayUndo: boolean;
}

/** What the last form came to. */
interface Outcome {
  done?: 'approved' | 'reopened';
  /** The child approval was turned on or off for. */
  set?: string;
  problem?: 'not-found' | 'week-over';
}

/**
 * What the page where heads approve children's tasks needs besides its data (CODE-9): what waits in
 * words, with days in `locale` (ADR-0008 §6), and what the last form came to.
 */
export function useApprovals(
  data: () => {
    locale: string;
    you: string;
    children: { id: string; name: string; needsApproval: boolean }[];
    waiting: WaitingData[];
  },
  outcome: () => Outcome | null | undefined,
) {
  const waiting = $derived.by(() => {
    const { locale, you, waiting: list } = data();
    return list.map(({ id, task, day, when, doers, mayUndo }) => {
      const named = { task, day: weekDay(day, locale) };
      const names = doers.map((doer) =>
        doer.id === you ? m['plan.you']() : (doer.name ?? m['plan.a-former-member']()),
      );
      return {
        id,
        task,
        by: m['approvals.done-by']({ doers: listOf(names, locale) }),
        day: pastDayWords(when, day, locale),
        approve: m['approvals.approve-label'](named),
        notDone: mayUndo ? m['approvals.not-done-label'](named) : null,
      };
    });
  });

  const status = $derived.by(() => {
    const last = outcome();
    if (last?.done === 'approved') return m['approvals.approved']();
    if (last?.done === 'reopened') return m['approvals.reopened']();
    const child = data().children.find(({ id }) => id === last?.set);
    if (!child) return '';
    return child.needsApproval
      ? m['approvals.turned-on']({ name: child.name })
      : m['approvals.turned-off']({ name: child.name });
  });

  return {
    get waiting() {
      return waiting;
    },
    /** What the last form did (UI-12). */
    get status() {
      return status;
    },
    /** Why it didn't go through (CODE-13), or null. */
    get problem() {
      const problem = outcome()?.problem;
      if (!problem) return null;
      return problem === 'week-over' ? m['approvals.week-over']() : m['approvals.gone']();
    },
    /** Sends a form. The list then shows what waits now, also when it didn't go through. */
    send: (() =>
      ({ update }) =>
        update({ refreshAll: true })) satisfies SubmitFunction,
  };
}
