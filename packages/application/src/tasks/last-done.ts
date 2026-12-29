import { completions, occurrences, tasks, type Transaction, scheduleDate } from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, eq, inArray, isNotNull, max } from 'drizzle-orm';

/**
 * The day each task was last done on, in `timeZone`, by its latest completion: any completion of
 * it resets a "since last done" clock (ADR-0004 §8).
 */
export async function lastDoneOf(tx: Transaction, timeZone: string) {
  const rows = await tx
    .select({ taskId: occurrences.taskId, at: max(completions.at) })
    .from(completions)
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .groupBy(occurrences.taskId);
  const days = new Map<string, Temporal.PlainDate>();
  for (const { taskId, at } of rows) {
    if (at) {
      days.set(
        taskId,
        householdDate(Temporal.Instant.fromEpochMilliseconds(at.getTime()), timeZone),
      );
    }
  }
  return days;
}

/**
 * The dates of each "since last done" task's occurrences that are done or missed: its next one is on
 * another day, as an occurrence is stored once by its date (ADR-0004 §8).
 */
export async function closedDatesOf(tx: Transaction) {
  const rows = await tx
    .select({ taskId: occurrences.taskId, date: scheduleDate })
    .from(occurrences)
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(and(isNotNull(tasks.everyCount), inArray(occurrences.status, ['done', 'missed'])));
  const dates = new Map<string, Set<string>>();
  for (const { taskId, date } of rows) {
    dates.set(taskId, (dates.get(taskId) ?? new Set()).add(date));
  }
  return dates;
}
