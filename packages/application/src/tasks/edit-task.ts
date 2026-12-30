import { atVersion, inHousehold, nextVersion, schedules, tasks } from '@householdr/db';
import { can, isTaskBaseline, scheduleOfAdvanced, type WindowEdge } from '@householdr/domain';
import { and, eq, ne, notExists } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/membership';
import { storedSchedule } from './stored-schedule';
import { written } from './stored-task';
import { areasOf } from './areas';
import { scheduleToShare } from './shared-schedules';
import {
  advanced,
  refusedFields,
  shared,
  sinceLastDone,
  taskInput,
  taskReference,
  version,
  type TaskField,
} from './task-fields';
import { readTask, type EditableTask } from './task-to-edit';
import {
  changedFor,
  constrainedMembers,
  linkableTasks,
  sameRules,
  taskRulesInput,
  writeRules,
} from './task-rules';

export type EditTaskResult =
  | { ok: true }
  /** Only heads change tasks, once signed in with two factors (ADR-0001 §2, ADR-0010 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The household has no such task, or no longer. */
  | { ok: false; error: 'not-found' }
  /** The fields that aren't valid, in the form's order. */
  | { ok: false; error: 'invalid'; fields: TaskField[] }
  /** Someone changed it since the form was loaded, so nothing was saved: the task now (ADR-0019 §5). */
  | { ok: false; error: 'conflict'; current: EditableTask };

/** How hard the household finds the task, if it is sent (ADR-0003 §3c, clarification). */
const baselineInput = v.object({
  burden: v.optional(v.pipe(v.number(), v.check(isTaskBaseline))),
});

/**
 * Changes a task's name, duration, how often it is done, first time or on-miss policy, by a head
 * (ADR-0001 §2), from the version they saw (ADR-0019 §5). On a simple frequency, a new frequency or
 * first time rewrites the single rule of the task's own schedule (ADR-0004 §3), and the timing
 * follows the frequency, as when it was added (§4). Counted from when it was last done instead, it
 * has no schedule: its own goes, and comes back new if it returns to a frequency (§8). A task that
 * has started keeps its first time, or moves to a day from today on (`isStartDay`). On an advanced
 * schedule, its rules and dates replace those of its own schedule, keeping the first times and
 * dates it had (§3, clarification). Sharing another task's schedule, it follows that one, and its
 * own goes unless another task uses it; new dates for a task that shares its schedule change them
 * for every task on it, or give it dates of its own (§1, clarification). On a schedule, it is done
 * any time that week or at set times (§4, clarification). Its minimum age, constraints and link
 * are replaced by those sent, for members and other tasks of the household (ADR-0001 §3, §7, with
 * their clarifications), and the activity log shows whose constraint changed, one entry each, never
 * the task or what was set (ADR-0018 §5, clarification). How hard it is for the household moves where every member's estimate
 * starts, and none of their own answers (ADR-0003 §3c): it counts from the next plan on, and for
 * whatever goes to someone else in the current one, as any burden change does. Saved
 * unchanged, the task keeps its version. Without a name, a template's copy keeps following its
 * template's (ADR-0016 §6); with one, that is its name from then on. A task with a name of its own
 * needs one, so a form loaded while it still followed its template hears of the new name (ADR-0019
 * §5).
 */
export async function editTask(context: HouseholdContext, input: unknown): Promise<EditTaskResult> {
  const target = v.safeParse(taskReference, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  const { taskId } = target.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<EditTaskResult> => {
    // Locked before any task, as removing one locks it: new dates change every task on a schedule,
    // so two changes that each held a task could wait for the other's in a circle.
    const held = await holdHousehold(tx, context);
    if (!can(held.actor, { action: 'household.tasks' })) return { ok: false, error: 'not-allowed' };
    const { calendar } = held.planning;
    const conflict = async (): Promise<EditTaskResult> => {
      const now = await readTask(tx, taskId);
      return now
        ? { ok: false, error: 'conflict', current: now.task }
        : { ok: false, error: 'not-found' };
    };
    const found = await readTask(tx, taskId);
    if (!found) return { ok: false, error: 'not-found' };
    const { task: current, schedule } = found;
    const today = context.clock.now().toZonedDateTimeISO(calendar.timeZone).toPlainDate();
    const kept = {
      start: current.start,
      ...(current.schedule && { schedule: scheduleOfAdvanced(current.schedule) }),
    };
    // Without a name, a copy keeps following its template's; the form's checks still need one.
    const follows =
      current.name === undefined && v.is(v.looseObject({ name: v.optional(v.undefined()) }), input);
    const sent = follows ? { ...input, name: current.template } : input;
    const parsed = v.safeParse(taskInput(today, kept), sent);
    const seen = v.safeParse(v.looseObject({ version }), input);
    const memberIds = new Set((await constrainedMembers(tx)).map(({ id }) => id));
    const linkable = new Set((await linkableTasks(tx, taskId)).map(({ id }) => id));
    const rules = v.safeParse(taskRulesInput(memberIds, linkable), input);
    const baseline = v.safeParse(baselineInput, input);
    if (!parsed.success || !seen.success || !rules.success || !baseline.success) {
      // A form loaded before someone else's change hears of that change first: what is refused
      // now, such as a first time the task no longer has, may be what the form was loaded with.
      if (seen.success && seen.output.version !== current.version) return conflict();
      const issues = [
        ...(parsed.success ? [] : parsed.issues),
        ...(rules.success ? [] : rules.issues),
        ...(baseline.success ? [] : baseline.issues),
      ];
      return { ok: false, error: 'invalid', fields: refusedFields(issues) };
    }
    const next = parsed.output;
    const { burden = current.burden } = baseline.output;
    const name = follows ? null : next.name;
    const areaId = next.areaId ?? null;
    // In one of the household's areas, if any (ADR-0001 §1, clarification).
    if (areaId !== null && !(await areasOf(tx)).some(({ id }) => id === areaId)) {
      return { ok: false, error: 'invalid', fields: ['area'] };
    }
    // The schedule it is to share, which must be one of the household's (ADR-0004 §1).
    const sharing =
      next.frequency === shared ? await scheduleToShare(tx, next.sharedWith) : undefined;
    if (next.frequency === shared && !sharing) {
      return { ok: false, error: 'invalid', fields: ['sharedWith'] };
    }
    const { schedule: dates, columns } = written(next, sharing?.schedule);
    const sameRepeat =
      next.frequency === shared
        ? sharing?.id === schedule?.id
        : next.frequency === current.frequency &&
          (next.frequency === advanced
            ? current.schedule !== undefined &&
              isDeepStrictEqual(
                storedSchedule(scheduleOfAdvanced(next.schedule)),
                storedSchedule(scheduleOfAdvanced(current.schedule)),
              )
            : next.start.equals(current.start) &&
              (next.frequency !== sinceLastDone ||
                (next.everyCount === current.every?.count &&
                  next.everyUnit === current.every.unit)));
    const nextWindow = next.frequency === sinceLastDone ? undefined : next.window;
    const sameWindow =
      nextWindow === undefined || current.window === undefined
        ? nextWindow === current.window
        : sameEdge(nextWindow.from, current.window.from) &&
          sameEdge(nextWindow.to, current.window.to);
    const sameWho = sameRules(rules.output, current);
    const changed =
      !sameRepeat ||
      !sameWho ||
      areaId !== (current.areaId ?? null) ||
      !sameWindow ||
      name !== (current.name ?? null) ||
      next.duration !== current.duration ||
      burden !== current.burden ||
      columns.onMiss !== current.onMiss;
    // Nothing to write, so the task keeps its version, even when the form's is older: what it
    // sent is what the task is.
    if (!changed) return { ok: true };
    // Only while the task is still at the version the form was loaded with (ADR-0019 §5), which
    // also holds its row until the transaction ends.
    const [claimed] = await tx
      .update(tasks)
      .set({ version: nextVersion(tasks) })
      .where(atVersion(tasks, taskId, seen.output.version))
      .returning({ id: tasks.id });
    if (!claimed) return conflict();
    // New dates for a task that shares them change them for every task on its schedule, unless
    // they are its own (ADR-0004 §1, clarification).
    const ownDates = 'ownDates' in next && next.ownDates && current.sharedWith.length > 0;
    let scheduleId = schedule?.id ?? null;
    if (sharing) {
      scheduleId = sharing.id;
    } else if (dates && schedule && !sameRepeat && !ownDates) {
      // The schedule has its own version (ADR-0019 §5).
      const [rewritten] = await tx
        .update(schedules)
        .set({ ...storedSchedule(dates), version: nextVersion(schedules) })
        .where(atVersion(schedules, schedule.id, schedule.version))
        .returning({ id: schedules.id });
      if (!rewritten) return conflict();
      // The dates are part of every task on the schedule, so each is at a new version, and a form
      // loaded before this change is told of it instead of putting its dates back (ADR-0019 §5).
      await tx
        .update(tasks)
        .set({ version: nextVersion(tasks) })
        .where(and(eq(tasks.scheduleId, schedule.id), ne(tasks.id, taskId)));
    } else if (dates && (!schedule || (!sameRepeat && ownDates))) {
      const [added] = await tx
        .insert(schedules)
        .values({ householdId: context.householdId, ...storedSchedule(dates) })
        .returning({ id: schedules.id });
      if (!added) throw new Error('No schedule was written.');
      scheduleId = added.id;
    } else if (!dates) {
      scheduleId = null;
    }
    await tx
      .update(tasks)
      .set({ name, duration: next.duration, prior: burden, areaId, scheduleId, ...columns })
      .where(eq(tasks.id, taskId));
    if (!sameWho) {
      await writeRules(tx, context.householdId, taskId, rules.output);
      const log = changeLog(tx, context, held);
      for (const id of changedFor(current, rules.output)) await log('limits.changed', id);
    }
    if (schedule && scheduleId !== schedule.id) {
      // The schedule it leaves goes, unless another task uses it too (ADR-0004 §1).
      await tx
        .delete(schedules)
        .where(
          and(
            eq(schedules.id, schedule.id),
            notExists(
              tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.scheduleId, schedule.id)),
            ),
          ),
        );
    }
    return { ok: true };
  });
}

/** Whether two edges of a fixed window are the same day and time (ADR-0004 §4). */
const sameEdge = (a: WindowEdge, b: WindowEdge) =>
  a.dayOffset === b.dayOffset && a.time.equals(b.time);
