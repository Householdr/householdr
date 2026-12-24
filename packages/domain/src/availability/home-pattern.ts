import type { Weekday } from '../schedules/advanced';
import type { Window } from '../schedules/occurrence';
import type { HouseholdCalendar } from '../schedules/week';
import { availableWindows, type Absence, type DatedPattern } from './availability';

/**
 * When a member is normally here, in one of the shapes the app offers (ADR-0005 §2, clarification):
 * on some days every week, between two times; every week from a day to a day; or every other week
 * from a day to a day, which one of the days it starts on places. An end that isn't later than its
 * start is on the next day, or for `week` and `fortnight` a week later.
 */
export type HomePattern =
  | { kind: 'days'; days: readonly Weekday[]; from: Temporal.PlainTime; to: Temporal.PlainTime }
  | {
      kind: 'week';
      fromDay: Weekday;
      from: Temporal.PlainTime;
      toDay: Weekday;
      to: Temporal.PlainTime;
    }
  | {
      kind: 'fortnight';
      start: Temporal.PlainDate;
      from: Temporal.PlainTime;
      toDay: Weekday;
      to: Temporal.PlainTime;
    };

const byDay = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;

/**
 * The pattern as it counts from `first` on, up to `last` or for good: one rule, as a task's
 * schedule has (ADR-0004 §5), which starts early enough for someone already here on `first`.
 */
export function datedPattern(
  pattern: HomePattern,
  first: Temporal.PlainDate,
  last?: Temporal.PlainDate,
): DatedPattern {
  const endsLater = Temporal.PlainTime.compare(pattern.to, pattern.from) > 0;
  const dated = (rrule: string, start: Temporal.PlainDate, days: number): DatedPattern => ({
    schedule: { rules: [{ rrule, start }], extraDates: [], exceptionDates: [] },
    from: { dayOffset: 0, time: pattern.from },
    to: { dayOffset: days, time: pattern.to },
    first,
    ...(last && { last }),
  });
  // The latest day before `first` that covers the longest a time here lasts, a week.
  const until = first.subtract({ weeks: 1 });
  if (pattern.kind === 'days') {
    const on = pattern.days.toSorted((a, b) => a - b).map((day) => byDay[day - 1]);
    return dated(`FREQ=WEEKLY;BYDAY=${on.join(',')}`, until, endsLater ? 0 : 1);
  }
  const fortnight = pattern.kind === 'fortnight';
  const near = fortnight ? pattern.start : first.add({ days: pattern.fromDay - first.dayOfWeek });
  const every = fortnight ? 14 : 7;
  const past = ((near.until(until).days % every) + every) % every;
  // From its first day to its last; a week on when that is the same day and it would end first.
  const days = (pattern.toDay - near.dayOfWeek + 7) % 7 || (endsLater ? 0 : 7);
  const rrule = fortnight ? 'FREQ=WEEKLY;INTERVAL=2' : 'FREQ=WEEKLY';
  return dated(rrule, until.subtract({ days: past }), days);
}

/** The days a pattern of every other week can name as one it starts on: two weeks around `today`. */
export function fortnightStarts(today: Temporal.PlainDate): Absence {
  return { from: today.subtract({ weeks: 2 }), to: today.add({ weeks: 2 }) };
}

/** `pattern`, placed by the next day it starts on from `today`, which is always one it can name. */
export function placedFrom(pattern: HomePattern, today: Temporal.PlainDate): HomePattern {
  if (pattern.kind !== 'fortnight') return pattern;
  const past = pattern.start.until(today).days;
  return { ...pattern, start: today.add({ days: ((-past % 14) + 14) % 14 }) };
}

/** What is wrong with a pattern: no days or one twice, a start too far off, or never away. */
export type HomePatternProblem = 'days' | 'start' | 'never-away';

/**
 * What keeps `pattern` from being set on the household's date `today`, if anything (ADR-0005 §2,
 * clarification). One that is never away is no pattern: without one a member is always here.
 */
export function homePatternProblem(
  pattern: HomePattern,
  today: Temporal.PlainDate,
  calendar: HouseholdCalendar,
): HomePatternProblem | undefined {
  if (pattern.kind === 'days') {
    const { days } = pattern;
    if (days.length === 0 || new Set(days).size < days.length) return 'days';
  }
  if (pattern.kind === 'fortnight') {
    const { from, to } = fortnightStarts(today);
    const { start } = pattern;
    if (Temporal.PlainDate.compare(start, from) < 0 || Temporal.PlainDate.compare(start, to) > 0) {
      return 'start';
    }
  }
  const range = daysFrom(today, 14, calendar);
  const [here] = hereIn([datedPattern(pattern, today)], range, calendar);
  const always = here !== undefined && here.start.equals(range.start) && here.end.equals(range.end);
  return always ? 'never-away' : undefined;
}

/**
 * The next `count` times `pattern` has someone here from `today` on, to show before it is set. Each
 * shape has at least one in any two weeks.
 */
export function nextTimesHere(
  pattern: HomePattern,
  today: Temporal.PlainDate,
  count: number,
  calendar: HouseholdCalendar,
): Window[] {
  const range = daysFrom(today, (count + 1) * 14, calendar);
  return hereIn([datedPattern(pattern, today)], range, calendar).slice(0, count);
}

/**
 * The days in the `count` from `today` that `patterns` have someone away from start to end, as
 * ranges: what the rest of the household sees of them, never a time (ADR-0018 §3).
 */
export function wholeDaysAway(
  patterns: readonly DatedPattern[],
  today: Temporal.PlainDate,
  count: number,
  calendar: HouseholdCalendar,
): Absence[] {
  const here = hereIn(patterns, daysFrom(today, count, calendar), calendar);
  const away: Absence[] = [];
  for (let n = 0; n < count; n++) {
    const day = today.add({ days: n });
    const { start, end } = daysFrom(day, 1, calendar);
    const partly = here.some(
      (window) =>
        Temporal.ZonedDateTime.compare(window.start, end) < 0 &&
        Temporal.ZonedDateTime.compare(window.end, start) > 0,
    );
    if (partly) continue;
    const last = away.at(-1);
    if (last?.to.add({ days: 1 }).equals(day)) away[away.length - 1] = { from: last.from, to: day };
    else away.push({ from: day, to: day });
  }
  return away;
}

const hereIn = (patterns: readonly DatedPattern[], range: Window, calendar: HouseholdCalendar) =>
  availableWindows({ patterns, absences: [], unavailable: [] }, range, calendar);

/** The `count` days from `day` on, in the household's time zone. */
function daysFrom(day: Temporal.PlainDate, count: number, { timeZone }: HouseholdCalendar): Window {
  return {
    start: day.toZonedDateTime({ timeZone }),
    end: day.add({ days: count }).toZonedDateTime({ timeZone }),
  };
}
