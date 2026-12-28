import { inHousehold } from '@householdr/db';
import type { HouseholdContext } from '../households/membership';
import { editTask, type EditTaskResult } from './edit-task';
import { advanced } from './task-fields';
import { constrainedMembers, linkableTasks } from './task-rules';
import { readTask, type EditableTask } from './task-to-edit';

/** The days a task gets, as its form sends them, for `editTask` to check. */
interface SentDays {
  taskId: string;
  version?: unknown;
  rules?: unknown;
  extraDates?: unknown;
  exceptionDates?: unknown;
  ownDates?: unknown;
}

/**
 * Puts a task of the household on other days, from the version they were given for: the rules, extra
 * dates and exception dates of the advanced editor (ADR-0004 §3), checked and written as `editTask`
 * does, for the tasks that share its schedule too unless it gets dates of its own (§1,
 * clarification). The rest of the task stays as it is, its set times around each date included (§4).
 */
export async function editDays(context: HouseholdContext, days: SentDays): Promise<EditTaskResult> {
  const { taskId, version, rules, extraDates, exceptionDates, ownDates } = days;
  const kept = await inHousehold(context.db, context.householdId, async (tx) => {
    const found = await readTask(tx, taskId);
    return (
      found && unchanged(found.task, await linkableTasks(tx, taskId), await constrainedMembers(tx))
    );
  });
  if (!kept) return { ok: false, error: 'not-found' };
  // Should the task change in between, its version does too, and `editTask` says so (ADR-0019 §5).
  return editTask(context, {
    ...kept,
    taskId,
    version,
    frequency: advanced,
    rules,
    extraDates,
    exceptionDates,
    ownDates,
  });
}

/**
 * What `editTask` takes to leave everything but a task's dates as it is: its own name, or none
 * while it follows its template's. A link to a task since removed, which no longer counts (ADR-0001
 * §7, clarification), goes, as when the task's own page saves it, and so does a constraint for
 * someone who is no longer a member (§3, clarification).
 */
function unchanged(
  task: EditableTask,
  linkable: readonly { id: string }[],
  current: readonly { id: string }[],
) {
  const { name, duration, areaId, onMiss, window, minimumAge, constraints, linkedTo } = task;
  return {
    name,
    duration,
    areaId,
    onMiss,
    ...(window && {
      when: 'set',
      fromDay: window.from.dayOffset,
      fromTime: window.from.time.toString({ smallestUnit: 'minute' }),
      toDay: window.to.dayOffset,
      toTime: window.to.time.toString({ smallestUnit: 'minute' }),
    }),
    minimumAge,
    constraints: constraints.filter(({ memberId }) => current.some(({ id }) => id === memberId)),
    linkedTo: linkable.some(({ id }) => id === linkedTo) ? linkedTo : undefined,
  };
}
