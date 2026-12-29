import type { PlannedOccurrence } from '../allocation/units';
import { occurrences, oneOffOccurrence, type Window } from '../schedules/occurrence';
import type { AwayPeriod } from '../schedules/since-last-done';
import { planWeek, type HouseholdCalendar, type PlanWeek } from '../schedules/week';
import { ownDays } from './own-days';
import {
  awayThroughout,
  nextDate,
  occurrenceId,
  windowDays,
  type PlanTask,
} from './week-occurrences';

/** How far a task's next time is looked for, in months: soon first, as most come within weeks. */
const horizons = [2, 24];

/**
 * A task's next time after plan week `week`, which can be done ahead (ADR-0002 §4, clarification):
 * the first occurrence, with its own window, that no plan has had yet and nobody did. For one that
 * floats, that can be one whose window has begun but that no plan placed. A time that has passed by
 * `now`, or falls while the household is away, is none; nor is one more than two years on.
 */
export function nextAhead(
  task: PlanTask,
  {
    week,
    calendar,
    away,
    taken,
    now,
  }: {
    week: PlanWeek;
    calendar: HouseholdCalendar;
    away: readonly AwayPeriod[];
    /** The dates, as `YYYY-MM-DD`, of its occurrences that a plan has or had, or that are done. */
    taken: ReadonlySet<string>;
    now: Temporal.Instant;
  },
): PlannedOccurrence | undefined {
  const r = task.recurrence;
  const weekEnd = week.end.toZonedDateTime({ timeZone: calendar.timeZone });
  const named = (date: Temporal.PlainDate, window: Window): PlannedOccurrence => ({
    id: occurrenceId(task.id, date),
    task: task.id,
    date,
    window,
  });
  const stillAhead = ({ date, window }: { date: Temporal.PlainDate; window: Window }) =>
    !taken.has(date.toString()) &&
    Temporal.Instant.compare(window.end.toInstant(), now) > 0 &&
    !awayThroughout(windowDays(window), away);

  if (r.kind === 'sinceLastDone') {
    const date = nextDate(r, away);
    return named(date, oneOffOccurrence(date, undefined, calendar).window);
  }
  if (r.kind === 'oneOff') {
    const one = oneOffOccurrence(r.date, r.deadline, calendar);
    const later = Temporal.ZonedDateTime.compare(one.window.end, weekEnd) > 0;
    return later && stillAhead(one) ? named(one.date, one.window) : undefined;
  }
  // One that floats can have come before this week, and still be to do in a later one.
  const from = r.timing.kind === 'floating' ? week.start.subtract({ years: 1 }) : week.end;
  for (const months of horizons) {
    const found = occurrences(r.schedule, r.timing, from, week.end.add({ months }), calendar);
    const dates = r.timing.kind === 'flexible' ? found.map(({ date }) => date) : [];
    const next = found.find((one) => {
      if (r.timing.kind === 'floating') {
        return Temporal.ZonedDateTime.compare(one.window.end, weekEnd) > 0 && stillAhead(one);
      }
      const days = ownDays(one.date, dates, planWeek(one.date, calendar), calendar.timeZone);
      return stillAhead(one) && !(days && awayThroughout(windowDays(days), away));
    });
    if (next) return named(next.date, next.window);
  }
  return undefined;
}
