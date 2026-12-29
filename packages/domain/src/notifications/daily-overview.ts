import { isAway, type AwayPeriod } from '../schedules/since-last-done';

/** How long after its time a daily overview still comes, as after an interruption of the worker. */
const comesWithin = Temporal.Duration.from({ hours: 1 });

/**
 * Whether the overview of the day that `now` is in comes now, for a member who gets it at `time`,
 * read in `timeZone`, the household's (ADR-0014 §2, §4, clarifications): from then on, up to an hour
 * later. After that there is none that day, so that choosing an earlier time, or a task added in the
 * afternoon, brings none hours later. A time that a daylight-saving change skips comes an
 * hour later on the clock.
 */
export function isOverviewTime(
  now: Temporal.Instant,
  time: Temporal.PlainTime,
  timeZone: string,
): boolean {
  const day = now.toZonedDateTimeISO(timeZone).toPlainDate();
  const comes = day.toPlainDateTime(time).toZonedDateTime(timeZone).toInstant();
  return (
    Temporal.Instant.compare(now, comes) >= 0 &&
    Temporal.Instant.compare(now, comes.add(comesWithin)) < 0
  );
}

/** An open task in a published plan, as the daily overview counts it. */
export interface OverviewTask {
  id: string;
  /** For a task at set times, its window (ADR-0004 §4); none for one without. */
  setTimes: { start: Temporal.Instant; end: Temporal.Instant } | null;
  /** The day it is planned for. */
  date: Temporal.PlainDate;
}

/**
 * Those of a member's open `tasks` that the overview of `day` counts, read in `timeZone`, the
 * household's (ADR-0014 §2, clarification): those at set times whose window has a part in that day,
 * and those without whose date it is. None on a day the household is away (ADR-0005 §5).
 */
export function overviewOf<Task extends OverviewTask>(
  tasks: readonly Task[],
  day: Temporal.PlainDate,
  { timeZone, away }: { timeZone: string; away: readonly AwayPeriod[] },
): Task[] {
  if (isAway(day, away)) return [];
  const begins = day.toZonedDateTime(timeZone).toInstant();
  const ends = day.add({ days: 1 }).toZonedDateTime(timeZone).toInstant();
  return tasks.filter(({ setTimes, date }) =>
    setTimes
      ? Temporal.Instant.compare(setTimes.start, ends) < 0 &&
        Temporal.Instant.compare(setTimes.end, begins) > 0
      : date.equals(day),
  );
}
