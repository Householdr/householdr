import { households, inHousehold, schedules } from '@householdr/db';
import { can, runsOutAfter } from '@householdr/domain';
import { eq, sql } from 'drizzle-orm';
import type { HouseholdContext } from '../households/membership';
import { tasksBySchedule } from './shared-schedules';
import { scheduleOf } from './stored-schedule';
import type { NamedTask } from './task-name';

/** Tasks on one schedule that has no dates after `last` (ADR-0042 §3). */
export interface RunOut {
  /** By name: more than one if they share the schedule (ADR-0004 §1). */
  tasks: [NamedTask, ...NamedTask[]];
  last: Temporal.PlainDate;
}

/**
 * The household's tasks whose dates run out within four weeks, or did, for a head to give them new
 * ones (ADR-0042 §3): the first to run out first. None for anyone else, who can't.
 */
export async function datesRunOut(context: HouseholdContext): Promise<RunOut[]> {
  if (!can(context.member, { action: 'household.tasks' })) return [];
  return inHousehold(context.db, context.householdId, async (tx) => {
    const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const today = context.clock.now().toZonedDateTimeISO(household.timeZone).toPlainDate();
    // Only a schedule of dates runs out.
    const rows = await tx
      .select()
      .from(schedules)
      .where(eq(schedules.rules, sql`'[]'::jsonb`));
    if (rows.length === 0) return [];
    const bySchedule = await tasksBySchedule(tx);
    return rows
      .flatMap((row): RunOut[] => {
        // The schedule of a removed task has none left.
        const [first, ...others] = bySchedule.get(row.id) ?? [];
        const last = runsOutAfter(scheduleOf(row), today);
        return first && last ? [{ tasks: [first, ...others], last }] : [];
      })
      .toSorted((a, b) => Temporal.PlainDate.compare(a.last, b.last));
  });
}
