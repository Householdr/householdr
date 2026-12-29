import type { PlannedOccurrence } from '../allocation/units';
import { householdDate } from '../households/date';
import {
  occurrences,
  oneOffOccurrence,
  type Occurrence,
  type Timing,
  type Window,
} from '../schedules/occurrence';
import type { Schedule } from '../schedules/schedule';
import { dueDate, isAway, type AwayPeriod, type Interval } from '../schedules/since-last-done';
import { planWeek, type HouseholdCalendar, type PlanWeek } from '../schedules/week';
import { intervalTimesPerYear, timesPerYear } from '../schedules/yearly';
import { ownDays } from './own-days';

/** How a task produces occurrences (ADR-0004). */
export type Recurrence =
  | { kind: 'schedule'; schedule: Schedule; timing: Timing }
  | { kind: 'oneOff'; date: Temporal.PlainDate; deadline?: Temporal.PlainDate }
  | SinceLastDoneRecurrence;

/** "About every N days after it was last done" (ADR-0004 §8), as it stands. */
export interface SinceLastDoneRecurrence {
  kind: 'sinceLastDone';
  every: Interval;
  start: Temporal.PlainDate;
  lastDone?: Temporal.PlainDate;
  /** The dates, as `YYYY-MM-DD`, of its occurrences that are done or missed. */
  closed?: ReadonlySet<string>;
}

export interface PlanTask {
  id: string;
  /** In minutes. */
  duration: number;
  recurrence: Recurrence;
  /**
   * What happens to an occurrence that isn't done (ADR-0001 §1, ADR-0002 §2); "since last done"
   * tasks always roll over (ADR-0004 §8).
   */
  onMiss: 'roll over' | 'lapse';
}

export interface WeekInput {
  /** Any day of the plan week. */
  week: Temporal.PlainDate;
  calendar: HouseholdCalendar;
  tasks: readonly PlanTask[];
  /**
   * Occurrences from earlier plans that are still open, each with its own window (as `occurrences`
   * gives it, not the week it was planned in).
   */
  open: readonly PlannedOccurrence[];
  /** Floating occurrences an earlier plan already placed, or that are closed, by id. */
  placedEarlier: ReadonlySet<string>;
  /** Occurrences done already, ahead of the week, by id: they are no work of it (ADR-0002 §4). */
  done?: ReadonlySet<string>;
  /** The day after the last week before this one that has a plan, if any has. */
  plannedUntil?: Temporal.PlainDate;
  away: readonly AwayPeriod[];
  /**
   * When the plan is made. A week planned once it has begun, as when a household starts now
   * (ADR-0007 §3), has days already gone (`goneDays`), and windows of today that have closed; a week
   * still to come has none.
   */
  now?: Temporal.Instant;
}

export interface WeekOccurrences {
  /** False for a week entirely inside a household-away period: no plan (ADR-0005 §5). */
  planned: boolean;
  /** What the allocator gets, in time order. */
  occurrences: PlannedOccurrence[];
  /**
   * Open occurrences that close as missed: lapsing ones whose window has ended, and rolled-over
   * ones a new occurrence of the same task replaces (ADR-0002 §2, clarifications), as any but the
   * next one of a "since last done" task (ADR-0004 §8).
   */
  missed: string[];
  /**
   * Floating occurrences that waited for a quiet week and are in no plan, as the household turned out
   * to be away for the last week of their window, each with its window: closed as missed, as they
   * lapse or a new occurrence of the same task replaces them (ADR-0005 §5).
   */
  neverPlanned: PlannedOccurrence[];
  /**
   * Occurrences whose whole window, or own days if they have them (ADR-0038 §2), falls while the
   * household is away, each with its window: closed as away.
   */
  skipped: PlannedOccurrence[];
}

/**
 * The occurrences of one plan week (ADR-0001 §7 step 1 with ADR-0002 §2, ADR-0004 §4 and §8,
 * ADR-0005 §5 and ADR-0006 §1, clarifications): those due this week, those still open from earlier
 * weeks, and the floating ones placed this week.
 */
export function weekOccurrences(input: WeekInput): WeekOccurrences {
  const { calendar } = input;
  const { start, end } = planWeek(input.week, calendar);
  // The days already gone count as days away (ADR-0007 §3): for whether the week gets a plan, and
  // for how far floating occurrences fill it. A schedule's dates on them aren't planned: its next
  // date is. They don't pause a "since last done" clock, which household-away days do.
  const { now } = input;
  const gone = now ? goneDays({ start, end }, householdDate(now, calendar.timeZone)) : [];
  const away = [...input.away, ...gone];
  const firstDay = gone[0]?.to.add({ days: 1 }) ?? start;
  const awayThrough = (from: Temporal.PlainDate, until: Temporal.PlainDate) =>
    awayThroughout({ start: from, end: until }, away);
  if (awayThrough(start, end)) {
    return { planned: false, occurrences: [], missed: [], neverPlanned: [], skipped: [] };
  }

  const week = window(start, end, calendar);
  const minutes = new Map(input.tasks.map((t) => [t.id, t.duration]));
  const cost = (o: PlannedOccurrence) => minutes.get(o.task) ?? 0;
  const planned = (task: string, o: Occurrence): PlannedOccurrence => ({
    id: occurrenceId(task, o.date),
    task,
    date: o.date,
    window: o.window,
  });
  // Nobody can do what closed before the plan is made (ADR-0007 §3, clarification).
  const closed = (w: Window) =>
    now !== undefined && Temporal.Instant.compare(w.end.toInstant(), now) <= 0;
  const windowAway = (w: Window) => awayThroughout(windowDays(w), away);

  const due: PlannedOccurrence[] = [];
  const floating: PlannedOccurrence[] = [];
  const skipped: PlannedOccurrence[] = [];
  const consider = (o: PlannedOccurrence) => {
    if (closed(o.window) || input.done?.has(o.id)) return;
    if (windowAway(o.days ?? o.window)) skipped.push(o);
    else due.push(o);
  };
  // One that could have been in the last plan, but waited for a later week that then got none, is
  // still open: it follows its on-miss policy (ADR-0005 §5).
  const plannedUntil = input.plannedUntil ?? start;
  const waited: PlannedOccurrence[] = [];
  const hasWaited = (w: Window) =>
    compare(w.end, week.start) <= 0 &&
    Temporal.PlainDate.compare(w.start.toPlainDate(), plannedUntil) < 0 &&
    Temporal.PlainDate.compare(plannedUntil, w.end.toPlainDate()) < 0;
  const float = (o: PlannedOccurrence) => {
    if (input.placedEarlier.has(o.id) || input.done?.has(o.id)) return;
    if (covers(o.window, week)) floating.push(o);
    else if (hasWaited(o.window)) waited.push(o);
  };

  for (const task of input.tasks) {
    const r = task.recurrence;
    if (r.kind === 'schedule' && r.timing.kind === 'floating') {
      const candidates = occurrences(
        r.schedule,
        r.timing,
        plannedUntil.subtract({ years: 1 }),
        end,
        calendar,
      );
      for (const o of candidates) float(planned(task.id, o));
    } else if (r.kind === 'schedule') {
      // The dates on days already gone aren't planned, but do count for which days are whose.
      const all = occurrences(r.schedule, r.timing, start, end.subtract({ days: 1 }), calendar);
      const dates = r.timing.kind === 'flexible' ? all.map((o) => o.date) : [];
      for (const o of all) {
        if (Temporal.PlainDate.compare(o.date, firstDay) < 0) continue;
        const days = ownDays(o.date, dates, { start, end }, calendar.timeZone);
        consider({ ...planned(task.id, o), ...(days && { days }) });
      }
    } else if (r.kind === 'oneOff') {
      const o = planned(task.id, oneOffOccurrence(r.date, r.deadline, calendar));
      if (within(o.window, week)) consider(o);
      else float(o);
    } else {
      const date = nextDate(r, input.away);
      if (Temporal.PlainDate.compare(date, end) < 0)
        due.push(planned(task.id, { date, window: week }));
    }
  }

  // Open occurrences: a lapsing one stays for what is left of its window, then closes as missed; a
  // rolling one takes the whole week, unless a new one of the same task replaces it.
  const missed: string[] = [];
  let kept: PlannedOccurrence[] = [];
  const dueTasks = new Set(due.map((o) => o.task));
  const policy = new Map(input.tasks.map((t) => [t.id, t.onMiss]));
  const sinceLastDone = new Set(
    input.tasks.filter((t) => t.recurrence.kind === 'sinceLastDone').map((t) => t.id),
  );
  const dueIds = new Set(due.map((o) => o.id));
  const isReplaced = (o: PlannedOccurrence) =>
    dueTasks.has(o.task) ||
    waited.some((w) => w.task === o.task && Temporal.PlainDate.compare(w.date, o.date) > 0);
  for (const o of [...input.open, ...waited]) {
    const onMiss = policy.get(o.task);
    if (!onMiss) throw new RangeError(`Unknown task ${o.task}`);
    if (sinceLastDone.has(o.task)) {
      if (!dueIds.has(o.id)) missed.push(o.id);
    } else if (onMiss === 'lapse') {
      if (compare(o.window.end, week.start) <= 0 || closed(o.window)) missed.push(o.id);
      else kept.push({ ...o, window: clip(o.window, week) });
    } else if (isReplaced(o)) {
      missed.push(o.id);
    } else {
      kept.push({ ...o, window: week });
    }
  }

  // Floating occurrences go into a quiet week, or into the last week of their window that has a
  // plan, soonest end first (ADR-0004 §4, clarification). The target follows the week's days at
  // home: a transition week's length (ADR-0006 §1, clarification), less the days the household is
  // away (ADR-0005 §5), such as the days before the first week's start (ADR-0007 §3).
  let total = [...due, ...kept].reduce((sum, o) => sum + cost(o), 0);
  let daysHome = 0;
  for (let day = start; Temporal.PlainDate.compare(day, end) < 0; day = day.add({ days: 1 })) {
    if (!isAway(day, away)) daysHome++;
  }
  const target = (averageWeeklyMinutes(input.tasks, start) * daysHome) / 7;
  const laterPlan = (w: Window) => {
    const last = w.end.toPlainDate();
    for (let s = end; Temporal.PlainDate.compare(s, last) < 0;) {
      const next = planWeek(s, calendar).end;
      if (!awayThrough(s, next)) return true;
      s = next;
    }
    return false;
  };
  const placed: PlannedOccurrence[] = [];
  floating.sort(
    (a, b) =>
      Temporal.ZonedDateTime.compare(a.window.end, b.window.end) ||
      cost(b) - cost(a) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  for (const o of floating) {
    if (total >= target && laterPlan(o.window)) continue;
    placed.push({ ...o, window: clip(o.window, week) });
    total += cost(o);
    for (const backlog of kept.filter((b) => b.task === o.task)) {
      missed.push(backlog.id);
      total -= cost(backlog);
    }
    kept = kept.filter((b) => b.task !== o.task);
  }

  const neverPlanned = waited.filter(({ id }) => missed.includes(id));
  return {
    planned: true,
    occurrences: [...due, ...kept, ...placed].sort(byStart),
    missed: missed.filter((id) => !neverPlanned.some((o) => o.id === id)).sort(),
    neverPlanned: neverPlanned.sort(byStart),
    skipped: skipped.sort(byStart),
  };
}

/**
 * The date of a "since last done" task's one open occurrence: its due date (ADR-0004 §8), or the
 * next day at home without an occurrence that is done or missed, as an occurrence is known by its
 * date. One done ahead can be due again on the very day it was.
 */
export function nextDate(
  { every, start, lastDone, closed }: SinceLastDoneRecurrence,
  away: readonly AwayPeriod[],
): Temporal.PlainDate {
  let date = dueDate({ every, start }, lastDone, away);
  while (closed?.has(date.toString())) {
    do date = date.add({ days: 1 });
    while (isAway(date, away));
  }
  return date;
}

// By window start, then id, so the same occurrences always come out in the same order.
function byStart(a: PlannedOccurrence, b: PlannedOccurrence) {
  return (
    Temporal.ZonedDateTime.compare(a.window.start, b.window.start) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * What an occurrence is known by across drafts and weeks: its task and its schedule date, as
 * `placedEarlier` and the ids this function gives name it.
 */
export function occurrenceId(task: string, date: Temporal.PlainDate): string {
  return `${task}@${date.toString()}`;
}

/**
 * Whether the household is away on every day from `start` up to `end`: a plan week entirely away
 * gets no plan (ADR-0005 §5).
 */
export function awayThroughout(days: PlanWeek, away: readonly AwayPeriod[]): boolean {
  for (
    let day = days.start;
    Temporal.PlainDate.compare(day, days.end) < 0;
    day = day.add({ days: 1 })
  ) {
    if (!isAway(day, away)) return false;
  }
  return true;
}

/** The days `window` touches, from its first up to and without the day after its last. */
export const windowDays = ({ start, end }: Window): PlanWeek => ({
  start: start.toPlainDate(),
  end: end.subtract({ nanoseconds: 1 }).toPlainDate().add({ days: 1 }),
});

/**
 * The days of `week` already gone on `today`, when its plan is made once it has begun, as when a
 * household starts now (ADR-0007 §3): the days before today, which count as household-away days,
 * so fair portions and floating occurrences count only the days left. None for a week still to
 * come; all of it for a week that is over.
 */
export function goneDays(week: PlanWeek, today: Temporal.PlainDate): AwayPeriod[] {
  if (Temporal.PlainDate.compare(today, week.start) <= 0) return [];
  const until = Temporal.PlainDate.compare(today, week.end) < 0 ? today : week.end;
  return [{ from: week.start, to: until.subtract({ days: 1 }) }];
}

/**
 * The minutes the schedules produce in a typical week: each task's duration times how often it
 * occurs in a year, over 52 (ADR-0004 §4 and §7, clarification). One-off tasks have no schedule.
 */
export function averageWeeklyMinutes(tasks: readonly PlanTask[], from: Temporal.PlainDate) {
  let total = 0;
  for (const task of tasks) {
    const r = task.recurrence;
    if (r.kind === 'schedule') total += task.duration * timesPerYear(r.schedule, from);
    if (r.kind === 'sinceLastDone') total += task.duration * intervalTimesPerYear(r.every);
  }
  return total / 52;
}

function window(start: Temporal.PlainDate, end: Temporal.PlainDate, calendar: HouseholdCalendar) {
  return {
    start: start.toZonedDateTime({ timeZone: calendar.timeZone }),
    end: end.toZonedDateTime({ timeZone: calendar.timeZone }),
  };
}

const compare = (a: Temporal.ZonedDateTime, b: Temporal.ZonedDateTime) =>
  Temporal.ZonedDateTime.compare(a, b);

function covers(w: Window, week: Window) {
  return compare(w.start, week.end) < 0 && compare(week.start, w.end) < 0;
}

function within(w: Window, week: Window) {
  return compare(week.start, w.start) <= 0 && compare(w.end, week.end) <= 0;
}

/** The part of an occurrence's window `w` that is in `week` (ADR-0004 §4). */
export function clip(w: Window, week: Window): Window {
  return {
    start: compare(w.start, week.start) < 0 ? week.start : w.start,
    end: compare(w.end, week.end) > 0 ? week.end : w.end,
  };
}
