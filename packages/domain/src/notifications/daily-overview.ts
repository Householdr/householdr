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
  /**
   * For one counted from when it was last done: the day it is due, before which it doesn't wait yet
   * (ADR-0004 §8, clarification). None for any other.
   */
  dueOn: Temporal.PlainDate | null;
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
 * Where an open task stands on a day: for that day, still to do from an earlier one, one that can wait
 * with the last day to do it `by`, or for later.
 */
export type DayPlace =
  { in: 'today' | 'earlier' | 'later' } | { in: 'can wait'; by: Temporal.PlainDate };

/**
 * Where `task` stands on `day`, read in `timeZone`, the household's (ADR-0014 §2, clarification;
 * ADR-0046). For that day are those at set times whose window has a part in it, and those planned for
 * it. The others can wait if they can be done that day and until their window closes, or their week
 * ends if they roll over. One counted from when it was last done is for later until it is due.
 */
export function placeOn(task: OverviewTask, day: Temporal.PlainDate, timeZone: string): DayPlace {
  const { window, setTimes, date, dueOn, waits, rollsUntil } = task;
  if (dueOn && Temporal.PlainDate.compare(dueOn, day) > 0) return { in: 'later' };
  const begins = day.toZonedDateTime(timeZone).toInstant();
  const ends = day.add({ days: 1 }).toZonedDateTime(timeZone).toInstant();
  const isPast = (end: Temporal.Instant) => Temporal.Instant.compare(end, begins) <= 0;
  const isAhead = Temporal.Instant.compare(window.start, ends) >= 0;
  if (setTimes ? !isAhead && !isPast(window.end) : date?.equals(day)) return { in: 'today' };
  // Until when it waits, as of that day.
  const until = rollsUntil && isPast(window.end) ? rollsUntil : window.end;
  if (waits && !isAhead && !isPast(until)) {
    const by = until.subtract({ nanoseconds: 1 }).toZonedDateTimeISO(timeZone).toPlainDate();
    return { in: 'can wait', by };
  }
  // One that is for its day alone goes by that day, as its window can be the whole week.
  const isLater = setTimes || waits || !date ? isAhead : Temporal.PlainDate.compare(date, day) > 0;
  return { in: isLater ? 'later' : 'earlier' };
}

const placeOrder = { today: 0, earlier: 1, 'can wait': 2, later: 3 };

/** The order of someone's own tasks on a day: that day's first, and what can wait by its last day. */
export const byPlace = (a: DayPlace, b: DayPlace) =>
  placeOrder[a.in] - placeOrder[b.in] ||
  (a.in === 'can wait' && b.in === 'can wait' ? Temporal.PlainDate.compare(a.by, b.by) : 0);

/**
 * What the overview of `day` counts of a member's open `tasks`, by where each stands that day
 * (`placeOn`): those for `today`, and `later` those that can wait. Nothing on a day the household is
 * away (ADR-0005 §5).
 */
export function overviewOf<Task extends OverviewTask>(
  tasks: readonly Task[],
  day: Temporal.PlainDate,
  { timeZone, away }: { timeZone: string; away: readonly AwayPeriod[] },
): { today: Task[]; later: OverviewLater | null } {
  if (isAway(day, away)) return { today: [], later: null };
  const placed = tasks.map((task) => ({ task, place: placeOn(task, day, timeZone) }));
  const lastDays = placed
    .flatMap(({ place }) => (place.in === 'can wait' ? [place.by] : []))
    .sort((a, b) => Temporal.PlainDate.compare(a, b));
  const [by] = lastDays;
  return {
    today: placed.filter(({ place }) => place.in === 'today').map(({ task }) => task),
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
