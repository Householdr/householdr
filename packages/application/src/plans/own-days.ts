import { occurrences, tasks, type Transaction, scheduleDate } from '@householdr/db';
import { ownDays, type PlanWeek } from '@householdr/domain';
import { and, eq, gte, isNotNull, lt } from 'drizzle-orm';

/**
 * The days each occurrence of the plan of `week` is for, where its task comes more than once in it
 * (ADR-0038 §1). They come from the dates its schedule had when the plan was made, as the stored
 * occurrences keep them, whatever became of these since: the schedule itself may have changed, which
 * counts from the next draft. Those at set times, and "since last done" and one-off tasks, have none.
 */
export async function ownDaysIn(tx: Transaction, week: PlanWeek, timeZone: string) {
  const midnight = (day: Temporal.PlainDate) =>
    new Date(day.toZonedDateTime({ timeZone }).epochMilliseconds);
  const rows = await tx
    .select({ task: occurrences.taskId, date: scheduleDate })
    .from(occurrences)
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        isNotNull(tasks.scheduleId),
        gte(occurrences.date, week.start.toString()),
        lt(occurrences.date, week.end.toString()),
        // Any time that week.
        eq(occurrences.windowStart, midnight(week.start)),
        eq(occurrences.windowEnd, midnight(week.end)),
      ),
    );
  const dates = new Map<string, Temporal.PlainDate[]>();
  for (const { task, date } of rows) {
    dates.set(task, [...(dates.get(task) ?? []), Temporal.PlainDate.from(date)]);
  }
  return ({ task, date }: { task: string; date: Temporal.PlainDate }) => {
    const own = dates.get(task) ?? [];
    return own.some((day) => day.equals(date)) ? ownDays(date, own, week, timeZone) : undefined;
  };
}

/**
 * Whether an occurrence of the plan of `week`, not at set times, can be done any day of it: carried
 * over from an earlier week, or open all of this one (ADR-0004 §4) and not for days of its own, which
 * `daysOf` gives (ADR-0038 §1).
 */
export function isForAnyDay(
  {
    task,
    date,
    windowStart,
    windowEnd,
  }: { task: string; date: string; windowStart: Date; windowEnd: Date },
  week: PlanWeek,
  timeZone: string,
  daysOf: Awaited<ReturnType<typeof ownDaysIn>>,
) {
  const midnight = (day: Temporal.PlainDate) => day.toZonedDateTime({ timeZone }).epochMilliseconds;
  return (
    date < week.start.toString() ||
    (windowStart.getTime() <= midnight(week.start) &&
      windowEnd.getTime() >= midnight(week.end) &&
      !daysOf({ task, date: Temporal.PlainDate.from(date) }))
  );
}
