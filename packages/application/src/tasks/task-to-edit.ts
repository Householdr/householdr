import { households, inHousehold, schedules, tasks, type Transaction } from '@householdr/db';
import { can, changedStartRange, scheduleDateRange } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/membership';
import { areasOf, type Area } from './areas';
import { tasksBySchedule, othersOn } from './shared-schedules';
import { repeatColumns, repeatOf, type TaskRepeat } from './stored-task';
import {
  constrainedMembers,
  linkableTasks,
  rulesOf,
  type ConstrainedMember,
  type TaskRules,
} from './task-rules';
import { taskReference } from './task-fields';
import { byName, taskNameOf, type NamedTask, type TaskName } from './task-name';

/**
 * A task as the form that changes it shows it, by its own name or its template's (ADR-0016 §6),
 * with the version it is changed from (ADR-0019 §5).
 */
export type EditableTask = TaskRepeat &
  TaskRules &
  TaskName & {
    id: string;
    /** In minutes. */
    duration: number;
    /**
     * How hard it is for the household, as a factor: its seed, or what a head made of it (ADR-0003
     * §3c). It says nothing about what members said themselves (§5).
     */
    burden: number;
    version: number;
    /** The other tasks on its schedule, by name (ADR-0004 §1, clarification). */
    sharedWith: NamedTask[];
    /** The area it is in, if any (ADR-0001 §1). */
    areaId?: string;
  };

/**
 * The task `taskId` of the household `tx` works in, and the id and version of its schedule if it
 * has one, or nothing if the household has no such task.
 */
export async function readTask(tx: Transaction, taskId: string) {
  const [row] = await tx
    .select({
      id: tasks.id,
      name: tasks.name,
      template: tasks.template,
      duration: tasks.duration,
      burden: tasks.prior,
      version: tasks.version,
      scheduleId: schedules.id,
      scheduleVersion: schedules.version,
      minimumAge: tasks.minimumAge,
      linkedTo: tasks.linkedTo,
      areaId: tasks.areaId,
      ...repeatColumns,
    })
    .from(tasks)
    .leftJoin(schedules, eq(schedules.id, tasks.scheduleId))
    // A removed task is hidden for good (ADR-0001 §1, clarification).
    .where(and(eq(tasks.id, taskId), eq(tasks.removed, false)));
  if (!row) return undefined;
  const { id, duration, burden, version, scheduleId, scheduleVersion } = row;
  const sharedWith = othersOn(await tasksBySchedule(tx), scheduleId, id);
  const rules = await rulesOf(tx, id, row);
  const task: EditableTask = {
    id,
    ...taskNameOf(row),
    duration,
    burden,
    version,
    sharedWith,
    ...(row.areaId !== null && { areaId: row.areaId }),
    ...rules,
    ...repeatOf(id, row),
  };
  const schedule =
    scheduleId === null || scheduleVersion === null
      ? undefined
      : { id: scheduleId, version: scheduleVersion };
  return { task, schedule };
}

/**
 * The days the date pickers of `task`'s form offer, given `today`: for a first time
 * (`changedStartRange`), and for an extra or exception date (`scheduleDateRange`), stretched to the
 * earliest it has already (ADR-0004 §3, clarification).
 */
export function editableDays(task: EditableTask, today: Temporal.PlainDate) {
  const { earliest, latest } = scheduleDateRange(today);
  const kept = [...(task.schedule?.extraDates ?? []), ...(task.schedule?.exceptionDates ?? [])];
  return {
    starts: changedStartRange(today, task.start),
    dates: {
      earliest: [earliest, ...kept].reduce((a, b) =>
        Temporal.PlainDate.compare(a, b) <= 0 ? a : b,
      ),
      latest,
    },
  };
}

type TaskToEditResult =
  | {
      ok: true;
      /** The household's name. */
      household: string;
      task: EditableTask;
      /** The days its date picker offers for its first time (`changedStartRange`). */
      starts: { earliest: Temporal.PlainDate; latest: Temporal.PlainDate };
      /**
       * The days its pickers offer for an extra or exception date (`scheduleDateRange`), stretched
       * to the earliest it has already (ADR-0004 §3, clarification).
       */
      dates: { earliest: Temporal.PlainDate; latest: Temporal.PlainDate };
      /** Today in the household's time zone: the first time a rule added to it starts with. */
      today: Temporal.PlainDate;
      /** The tasks on another calendar schedule, whose dates it can share (ADR-0004 §1). */
      shareable: NamedTask[];
      /** The household's members, by name, for its constraints (ADR-0001 §3, clarification). */
      members: ConstrainedMember[];
      /** The tasks it can be linked to, by name (ADR-0001 §7, clarification). */
      linkable: NamedTask[];
      /** The household's areas, by name (ADR-0001 §1). */
      areas: Area[];
    }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The household has no such task, or no longer. */
  | { ok: false; error: 'not-found' };

/** A task of the household, for a head to change or remove (ADR-0001 §2). */
export async function taskToEdit(
  context: HouseholdContext,
  input: unknown,
): Promise<TaskToEditResult> {
  if (!can(context.member, { action: 'household.tasks' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const target = v.safeParse(taskReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<TaskToEditResult> => {
    const [household] = await tx
      .select({ name: households.name, timeZone: households.timeZone })
      .from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const found = await readTask(tx, target.output.taskId);
    if (!found) return { ok: false, error: 'not-found' };
    const today = context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate();
    return {
      ok: true,
      household: household.name,
      task: found.task,
      ...editableDays(found.task, today),
      today,
      shareable: [...(await tasksBySchedule(tx)).entries()]
        .filter(([scheduleId]) => scheduleId !== found.schedule?.id)
        .flatMap(([, names]) => names)
        .toSorted(byName),
      members: await constrainedMembers(tx),
      linkable: await linkableTasks(tx, found.task.id),
      areas: await areasOf(tx),
    };
  });
}
