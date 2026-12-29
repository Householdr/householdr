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
  /** When it can be done in that plan. */
  window: { start: Temporal.Instant; end: Temporal.Instant };
  /** Whether it is done at set times (ADR-0004 §4), so belongs to each day its window has a part in. */
  setTimes: boolean;
  /** The day it is planned for; none for one that any day will do. */
  date: Temporal.PlainDate | null;
  /** Whether it can be done until its window closes, whatever its day (ADR-0046). */
  waits: boolean;
  /**
   * For one that waits and rolls over: when the plan's week ends, until which it waits once its window
   * has closed, as after a deadline (ADR-0002 §2). None for one that lapses, as its moment has passed.
   */
  rollsUntil: Temporal.Instant | null;
}

/** What someone has to do besides what is for today (ADR-0046): how much, and by when. */
export interface OverviewLater {
  count: number;
  /** The last day to do the first of them. */
  by: Temporal.PlainDate;
  /** Whether that is the last day for all of them. */
  all: boolean;
  /** How to say that day: it is the overview's own, its weekday tells it, or it takes the date too. */
  said: 'today' | 'weekday' | 'date';
}

/** How the overview of `day` says the day `by`: a weekday alone could mean another one a week away. */
function sayDay(by: Temporal.PlainDate, day: Temporal.PlainDate) {
  if (by.equals(day)) return 'today';
  return Temporal.PlainDate.compare(by, day.add({ weeks: 1 })) < 0 ? 'weekday' : 'date';
}

/**
 * What the overview of `day` counts of a member's open `tasks`, read in `timeZone`, the household's
 * (ADR-0014 §2, clarification; ADR-0046). For `today`: those at set times whose window has a part in
 * that day, and those planned for it. `later`: the others that can be done that day and wait until
 * their window closes, or their week ends if they roll over. Nothing on a day the household is away (ADR-0005 §5).
 */
export function overviewOf<Task extends OverviewTask>(
  tasks: readonly Task[],
  day: Temporal.PlainDate,
  { timeZone, away }: { timeZone: string; away: readonly AwayPeriod[] },
): { today: Task[]; later: OverviewLater | null } {
  if (isAway(day, away)) return { today: [], later: null };
  const begins = day.toZonedDateTime(timeZone).toInstant();
  const ends = day.add({ days: 1 }).toZonedDateTime(timeZone).toInstant();
  const isIn = (start: Temporal.Instant, end: Temporal.Instant) =>
    Temporal.Instant.compare(start, ends) < 0 && Temporal.Instant.compare(end, begins) > 0;
  /** Until when it waits, as of that day. */
  const until = ({ window: { end }, rollsUntil }: Task) =>
    rollsUntil && Temporal.Instant.compare(end, begins) <= 0 ? rollsUntil : end;
  const isForToday = (task: Task) =>
    task.setTimes ? isIn(task.window.start, task.window.end) : task.date?.equals(day) === true;
  const lastDays = tasks
    .filter((task) => task.waits && isIn(task.window.start, until(task)) && !isForToday(task))
    .map((task) =>
      until(task).subtract({ nanoseconds: 1 }).toZonedDateTimeISO(timeZone).toPlainDate(),
    )
    .sort((a, b) => Temporal.PlainDate.compare(a, b));
  const [by] = lastDays;
  return {
    today: tasks.filter(isForToday),
    later: by
      ? {
          count: lastDays.length,
          by,
          all: lastDays.every((last) => last.equals(by)),
          said: sayDay(by, day),
        }
      : null,
  };
}
