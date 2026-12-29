import type { WeekData } from '#lib/hooks/use-plan.svelte.js';
import { memberNames } from '#lib/member-names.js';
import { m } from '#lib/paraglide/messages.js';

/** What a page's data has when it shows the plan. */
interface PlanData {
  you: string;
  locale: string;
  thisWeek: WeekData | null;
  nextWeek: WeekData | null;
}

/** Whether a page with `data` shows the plan. */
export const showsPlan = (data: object): data is PlanData =>
  'thisWeek' in data && 'nextWeek' in data;

/** Whether another week is this week since, so that a plan with the same tasks is another one. */
export const weekTurned = (before: object, after: object) =>
  showsPlan(before) && showsPlan(after) && before.thisWeek?.start !== after.thisWeek?.start;

/** Every task of the plans in `data`, by the id of its assignment. */
const tasksOf = ({ thisWeek, nextWeek }: PlanData) =>
  new Map(
    [thisWeek, nextWeek]
      .filter((week) => week !== null)
      .flatMap((week) => [
        ...week.members.flatMap(({ assignments }) => assignments),
        ...week.unassigned,
      ])
      .map(({ id, task, completion }) => [id, { task, completion }]),
  );

/**
 * Which tasks were done or undone between two loads of the plan, in one sentence for whoever hears
 * the page (ADR-0019 §4), from what it shows its reader. It says nothing of tasks that changed
 * hands, came or went meanwhile. Empty when none was, or when the page shows no plan.
 */
export function completionsSaid(before: object, after: object): string {
  if (!showsPlan(before) || !showsPlan(after)) return '';
  const old = tasksOf(before);
  const known = [...tasksOf(after)].flatMap(([id, now]) => {
    const was = old.get(id);
    return was ? [{ ...now, was: was.completion }] : [];
  });
  const done = known.flatMap(({ task, completion, was }) =>
    completion && !was ? [{ task, doers: completion.doers }] : [],
  );
  const [first] = done;
  if (first) {
    return done.length > 1
      ? m['live.done-several']({ count: done.length })
      : m['live.done']({ task: first.task, doers: memberNames(first.doers, after) });
  }
  const reopened = known.find(({ completion, was }) => !completion && was);
  return reopened ? m['plan.reopened']({ task: reopened.task }) : '';
}
