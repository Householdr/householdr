import { households, inHousehold, tasks, type Transaction } from '@householdr/db';
import { can, templateKeys, templates } from '@householdr/domain';
import { and, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/membership';
import { editTask, type EditTaskResult } from './edit-task';
import { constrainedMembers, linkableTasks } from './task-rules';
import { advanced, taskReference } from './task-fields';
import { byName } from './task-name';
import { editableDays, readTask, type EditableTask } from './task-to-edit';

/** The templates that usually follow an outside calendar, such as waste collection (ADR-0007 §6). */
const calendarTemplates = templateKeys.filter((key) => templates[key].outsideCalendar);

/** The household's copies of `calendarTemplates`, renamed or not, by id. */
export async function calendarTaskIds(tx: Transaction): Promise<string[]> {
  const rows = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(inArray(tasks.template, calendarTemplates), eq(tasks.removed, false)));
  return rows.map(({ id }) => id);
}

type CalendarTasksResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      /** By name, each with the days its date pickers offer. */
      tasks: (EditableTask & ReturnType<typeof editableDays>)[];
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' };

/**
 * The household's tasks that usually follow an outside calendar, for a head to set their days as
 * setup's step 5 (ADR-0007 §2, §6): the copies of the templates marked so, renamed or not, each
 * as it is now, on its simple frequency until its days are set.
 */
export async function calendarTasks(context: HouseholdContext): Promise<CalendarTasksResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx): Promise<CalendarTasksResult> => {
    const [household] = await tx
      .select({ name: households.name, timeZone: households.timeZone })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const today = context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate();
    const list: (EditableTask & ReturnType<typeof editableDays>)[] = [];
    // A template is added once (ADR-0007 §2, clarification), so these are a few at most.
    for (const id of await calendarTaskIds(tx)) {
      const found = await readTask(tx, id);
      if (found) list.push({ ...found.task, ...editableDays(found.task, today) });
    }
    return { ok: true, household: household.name, tasks: list.toSorted(byName) };
  });
}

/**
 * Puts one of the household's `calendarTasks` on the days of its calendar, by a head, from the
 * version they saw (ADR-0007 §2 step 5): the rules, extra dates and exception dates of the
 * advanced editor (ADR-0004 §3), checked and written as `editTask` does, for the tasks that share
 * its schedule too unless it gets dates of its own (§1, clarification). The rest of the task stays
 * as it is, its set times around each date included (§4).
 */
export async function setCalendarDays(
  context: HouseholdContext,
  input: unknown,
): Promise<EditTaskResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const target = v.safeParse(taskReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  const { taskId, version, rules, extraDates, exceptionDates, ownDates } = target.output;
  const kept = await inHousehold(context.db, context.householdId, async (tx) => {
    if (!(await calendarTaskIds(tx)).includes(taskId)) return undefined;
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
