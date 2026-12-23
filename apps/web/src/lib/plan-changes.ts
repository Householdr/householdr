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

const showsPlan = (data: object): data is PlanData => 'thisWeek' in data && 'nextWeek' in data;

const weeksOf = ({ thisWeek, nextWeek }: PlanData) =>
  [thisWeek, nextWeek].filter((week) => week !== null);

type Task = WeekData['members'][number]['assignments'][number] | WeekData['unassigned'][number];

/** Every task of the plans in `data`, with who has it, by the id of its assignment. */
function tasksOf(data: PlanData) {
  const tasks = new Map<string, { task: Task; member: string | null }>();
  for (const { members, unassigned } of weeksOf(data)) {
    for (const { id, assignments } of members) {
      for (const task of assignments) tasks.set(task.id, { task, member: id });
    }
    for (const task of unassigned) tasks.set(task.id, { task, member: null });
  }
  return tasks;
}

/**
 * What changed between two loads of a page, in one sentence for whoever hears the page (ADR-0019 §4):
 * a plan published, a task done or open again, or that the plan changed; never why, or whose doing
 * that was. It comes from what the page shows its reader and nothing else. Empty when nothing worth
 * saying changed, or when the page shows no plan.
 */
export function planChangesSaid(before: object, after: object): string {
  if (!showsPlan(before) || !showsPlan(after)) return '';
  const published = (data: PlanData) =>
    weeksOf(data).filter(({ status }) => status === 'published');
  const known = new Set(published(before).map(({ start }) => start));
  const fresh = published(after).find(({ start }) => !known.has(start));
  if (fresh) {
    return fresh === after.thisWeek
      ? m['live.this-week-published']()
      : m['live.next-week-published']();
  }

  const [old, now] = [tasksOf(before), tasksOf(after)];
  const same = [...now].flatMap(([id, { task, member }]) => {
    const was = old.get(id);
    return was ? [{ task, member, was }] : [];
  });
  const done = same.filter(({ task, was }) => task.completion && !was.task.completion);
  const reopened = same.filter(({ task, was }) => !task.completion && was.task.completion);
  const [only] = done;
  if (only?.task.completion && done.length === 1) {
    const doers = memberNames(only.task.completion.doers, after);
    return m['live.done']({ task: only.task.task, doers });
  }
  if (done.length > 1) return m['live.done-several']({ count: done.length });
  const [open] = reopened;
  if (open && reopened.length === 1) return m['plan.reopened']({ task: open.task.task });

  const moved = same.some(({ member, was }) => member !== was.member);
  const others = same.length !== now.size || same.length !== old.size;
  return moved || others || reopened.length > 0 ? m['live.plan-changed']() : '';
}
