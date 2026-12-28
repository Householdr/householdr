import type { Window } from '../schedules/occurrence';
import type { PlanWeek } from '../schedules/week';

/**
 * The days a task without set times is for on `date`, when it comes more than once in plan week
 * `week` (ADR-0038 §1): from that date until the day before the next of its `dates`, or until the
 * week ends. None for a date it comes on alone in that week, or one outside it, as for an
 * occurrence carried over: that is for any time that week.
 */
export function ownDays(
  date: Temporal.PlainDate,
  dates: readonly Temporal.PlainDate[],
  week: PlanWeek,
  timeZone: string,
): Window | undefined {
  const inWeek = (day: Temporal.PlainDate) =>
    Temporal.PlainDate.compare(week.start, day) <= 0 &&
    Temporal.PlainDate.compare(day, week.end) < 0;
  const others = dates.filter((other) => inWeek(other) && !other.equals(date));
  if (!inWeek(date) || others.length === 0) return undefined;
  const [next = week.end] = others
    .filter((other) => Temporal.PlainDate.compare(other, date) > 0)
    .sort((a, b) => Temporal.PlainDate.compare(a, b));
  return { start: date.toZonedDateTime({ timeZone }), end: next.toZonedDateTime({ timeZone }) };
}
