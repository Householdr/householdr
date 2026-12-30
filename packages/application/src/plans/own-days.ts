import { occurrences, tasks, type Transaction, scheduleDate } from '@householdr/db';
import { ownDays, type OverviewTask, type PlanWeek } from '@householdr/domain';
import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';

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

/** Whether a task is counted from when it was last done (ADR-0004 §8), as part of a query. */
export const isSinceLastDone = sql<boolean>`${tasks.everyCount} is not null`;

/**
 * The day an occurrence dated `date` is due, if its task is counted from when it was last done and that
 * is after the plan week from `start` began: it can be done ahead of it, but isn't for any day of that
 * week (ADR-0004 §8, clarification). Overdue or carried over, it is.
 */
export const dueWithin = (
  sinceLastDone: boolean,
  date: Temporal.PlainDate,
  { start }: Pick<PlanWeek, 'start'>,
) => (sinceLastDone && Temporal.PlainDate.compare(date, start) > 0 ? date : null);

/**
 * Whether an occurrence of the plan of `week` can be done any day of it: open all of it (ADR-0004 §4),
 * as one at set times is too once carried over (ADR-0002 §2, clarification), and not for days of its
 * own, which `daysOf` gives (ADR-0038 §1).
 */
export function isForAnyDay(
  occurrence: {
    task: string;
    date: string;
    timing: 'fixed' | 'flexible' | 'floating';
    windowStart: Date;
    windowEnd: Date;
  },
  week: PlanWeek,
  timeZone: string,
  daysOf: Awaited<ReturnType<typeof ownDaysIn>>,
) {
  const { task, date, timing, windowStart, windowEnd } = occurrence;
  const midnight = (day: Temporal.PlainDate) => day.toZonedDateTime({ timeZone }).epochMilliseconds;
  const allWeek =
    windowStart.getTime() <= midnight(week.start) && windowEnd.getTime() >= midnight(week.end);
  if (timing === 'fixed') return allWeek;
  // Its own date, in a week gone by, says nothing.
  return (
    date < week.start.toString() ||
    (allWeek && !daysOf({ task, date: Temporal.PlainDate.from(date) }))
  );
}

/**
 * When an occurrence of the plan of `week` counts in a daily overview (ADR-0014 §2, clarification,
 * ADR-0046): apart from today's when any day will do (`isForAnyDay`), and otherwise at its set times
 * or on its day. A one-off with a deadline has a day, and can be done until that deadline too, and
 * after it if it rolls over. One counted from when it was last done counts from the day it is due.
 */
export function overviewTimes(
  occurrence: Parameters<typeof isForAnyDay>[0] & {
    onMiss: 'roll over' | 'lapse';
    /** Whether its task is counted from when it was last done (ADR-0004 §8). */
    sinceLastDone: boolean;
  },
  week: PlanWeek,
  timeZone: string,
  daysOf: Awaited<ReturnType<typeof ownDaysIn>>,
): Omit<OverviewTask, 'id'> {
  const { task, timing, onMiss, sinceLastDone, windowStart, windowEnd } = occurrence;
  const instant = (at: Date) => Temporal.Instant.fromEpochMilliseconds(at.getTime());
  const date = Temporal.PlainDate.from(occurrence.date);
  const anyDay = isForAnyDay(occurrence, week, timeZone, daysOf);
  const setTimes = timing === 'fixed' && !anyDay;
  const waits = !setTimes && !daysOf({ task, date });
  return {
    window: { start: instant(windowStart), end: instant(windowEnd) },
    setTimes,
    date: anyDay ? null : date,
    dueOn: sinceLastDone ? date : null,
    waits,
    rollsUntil:
      waits && onMiss === 'roll over' ? week.end.toZonedDateTime({ timeZone }).toInstant() : null,
  };
}
