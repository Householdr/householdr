import { describe, expect, it } from 'vitest';
import type { Timing } from '../schedules/occurrence';
import { planWeek, type HouseholdCalendar } from '../schedules/week';
import { nextAhead } from './ahead';
import type { PlanTask } from './week-occurrences';

const date = (iso: string) => Temporal.PlainDate.from(iso);
const brussels: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const flexible: Timing = { kind: 'flexible' };
const floating: Timing = { kind: 'floating' };

const task = (recurrence: PlanTask['recurrence']): PlanTask => ({
  id: 'task',
  duration: 30,
  onMiss: 'roll over',
  recurrence,
});
const scheduled = (rrule: string, timing: Timing = flexible, start = '2026-01-01') =>
  task({
    kind: 'schedule',
    schedule: { rules: [{ rrule, start: date(start) }], extraDates: [], exceptionDates: [] },
    timing,
  });

/** The next time after the week of Monday 12 October 2026, seen on its Wednesday. */
const next = (
  of: PlanTask,
  { taken = [], away = [] }: { taken?: string[]; away?: [string, string][] } = {},
) =>
  nextAhead(of, {
    week: planWeek(date('2026-10-14'), brussels),
    calendar: brussels,
    away: away.map(([from, to]) => ({ from: date(from), to: date(to) })),
    taken: new Set(taken),
    now: Temporal.Instant.from('2026-10-14T08:00:00Z'),
  })?.date.toString();

describe('nextAhead (ADR-0002 §4, clarification)', () => {
  it('is the first date after this week', () => {
    expect(next(scheduled('FREQ=WEEKLY;BYDAY=WE'))).toBe('2026-10-21');
    expect(next(scheduled('FREQ=MONTHLY;BYMONTHDAY=1'))).toBe('2026-11-01');
  });

  it('looks further on for one that comes seldom, up to two years', () => {
    expect(next(scheduled('FREQ=YEARLY', flexible, '2026-05-01'))).toBe('2027-05-01');
    expect(next(scheduled('FREQ=YEARLY;INTERVAL=5', flexible, '2026-05-01'))).toBeUndefined();
  });

  it('passes over one that is taken, or falls while the household is away', () => {
    const vacuum = scheduled('FREQ=WEEKLY;BYDAY=WE');
    expect(next(vacuum, { taken: ['2026-10-21'] })).toBe('2026-10-28');
    expect(next(vacuum, { away: [['2026-10-19', '2026-10-25']] })).toBe('2026-10-28');
    // Any day of its week will do, so a few days away change nothing.
    expect(next(vacuum, { away: [['2026-10-20', '2026-10-22']] })).toBe('2026-10-21');
  });

  it('goes by its own days for one that comes several times a week (ADR-0038 §1)', () => {
    const plants = scheduled('FREQ=WEEKLY;BYDAY=MO,TH');
    expect(next(plants)).toBe('2026-10-19');
    expect(next(plants, { away: [['2026-10-19', '2026-10-21']] })).toBe('2026-10-22');
  });

  it('is the one under way for one that floats, unless a plan placed it', () => {
    const fridge = scheduled('FREQ=MONTHLY;BYMONTHDAY=1', floating);
    expect(next(fridge)).toBe('2026-10-01');
    expect(next(fridge, { taken: ['2026-10-01'] })).toBe('2026-11-01');
  });

  it('is a one-off of a later week, or whose deadline is in one', () => {
    const shelf = (day: string, deadline?: string) =>
      task({ kind: 'oneOff', date: date(day), ...(deadline && { deadline: date(deadline) }) });
    expect(next(shelf('2026-10-22'))).toBe('2026-10-22');
    expect(next(shelf('2026-10-22'), { taken: ['2026-10-22'] })).toBeUndefined();
    expect(next(shelf('2026-10-15'))).toBeUndefined();
    expect(next(shelf('2026-10-13', '2026-10-30'))).toBe('2026-10-13');
  });

  it('is when it is due for one counted from when it was last done', () => {
    const oven = task({
      kind: 'sinceLastDone',
      every: { count: 6, unit: 'weeks' },
      start: date('2026-01-01'),
      lastDone: date('2026-10-01'),
    });
    expect(next(oven)).toBe('2026-11-12');
  });
});
