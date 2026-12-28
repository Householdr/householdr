import { describe, expect, it } from 'vitest';
import type { Timing } from '../schedules/occurrence';
import type { Schedule } from '../schedules/schedule';
import type { HouseholdCalendar } from '../schedules/week';
import { ownDays } from './own-days';
import { weekOccurrences, type PlanTask, type WeekInput } from './week-occurrences';

// Which days a task that comes several times a week is for each time (ADR-0038 §1), and what the
// household's time away skips of it (§2).

const date = (iso: string) => Temporal.PlainDate.from(iso);
const brussels: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const task = (
  rrule: string,
  { timing = { kind: 'flexible' }, ...dates }: Partial<Schedule> & { timing?: Timing } = {},
): PlanTask => ({
  id: 'dinner',
  duration: 30,
  onMiss: 'lapse',
  recurrence: {
    kind: 'schedule',
    schedule: {
      rules: [{ rrule, start: date('2026-01-01') }],
      extraDates: [],
      exceptionDates: [],
      ...dates,
    },
    timing,
  },
});

/** The week of Monday 12 October 2026, unless `input` says otherwise. */
const plan = (planned: PlanTask, input: Partial<WeekInput> = {}) =>
  weekOccurrences({
    week: date('2026-10-12'),
    calendar: brussels,
    tasks: [planned],
    open: [],
    placedEarlier: new Set(),
    away: [],
    ownDays: true,
    ...input,
  });
/** `from-to`, by day of the month and both included, or `any` for any time that week. */
const daysOf = (...input: Parameters<typeof plan>) =>
  plan(...input).occurrences.map(({ days }) => {
    if (!days) return 'any';
    expect([days.start, days.end].map((edge) => edge.equals(edge.startOfDay()))).toEqual([
      true,
      true,
    ]);
    return `${String(days.start.day)}-${String(days.end.toPlainDate().subtract({ days: 1 }).day)}`;
  });

const everyDay = task('FREQ=DAILY');
const mondayAndThursday = task('FREQ=WEEKLY;BYDAY=MO,TH');

describe('the days a task is for (ADR-0038 §1)', () => {
  it('is each time that day, for one that comes every day', () => {
    expect(daysOf(everyDay)).toEqual([
      '12-12',
      '13-13',
      '14-14',
      '15-15',
      '16-16',
      '17-17',
      '18-18',
    ]);
  });

  it('runs until the day before the next one, or the week’s end', () => {
    expect(daysOf(mondayAndThursday)).toEqual(['12-14', '15-18']);
  });

  it('is any time that week for one that comes once, at whichever day', () => {
    expect(daysOf(task('FREQ=WEEKLY;BYDAY=TU'))).toEqual(['any']);
  });

  it('counts the dates a schedule adds, and not those it leaves out (ADR-0004 §2)', () => {
    const tuesdays = 'FREQ=WEEKLY;BYDAY=TU';
    expect(daysOf(task(tuesdays, { extraDates: [date('2026-10-16')] }))).toEqual([
      '13-15',
      '16-18',
    ]);
    const without = { exceptionDates: [date('2026-10-15')] };
    expect(daysOf(task('FREQ=WEEKLY;BYDAY=MO,TH', without))).toEqual(['any']);
  });

  it('leaves tasks at set times and other weeks’ dates as they are', () => {
    const edge = (time: string) => ({ dayOffset: 0, time: Temporal.PlainTime.from(time) });
    const timing: Timing = { kind: 'fixed', from: edge('18:00'), to: edge('20:00') };
    expect(new Set(daysOf(task('FREQ=DAILY', { timing })))).toEqual(new Set(['any']));
    const week = { start: date('2026-10-12'), end: date('2026-10-19') };
    const dates = ['2026-10-11', '2026-10-13', '2026-10-19'].map(date);
    for (const day of dates) expect(ownDays(day, dates, week, 'Europe/Brussels')).toBeUndefined();
  });

  it('changes nothing about when it can be done (§3), nor without the rule', () => {
    const without = plan(everyDay, { ownDays: false });
    expect(without.occurrences.every((o) => !('days' in o))).toBe(true);
    const windows = plan(everyDay).occurrences.map(({ window }) => window);
    expect(windows).toEqual(without.occurrences.map(({ window }) => window));
  });

  it('counts the schedule’s dates before the household started in a week cut off', () => {
    const now = Temporal.Instant.from('2026-10-14T10:00:00Z');
    expect(daysOf(everyDay, { now })).toEqual(['14-14', '15-15', '16-16', '17-17', '18-18']);
    expect(daysOf(mondayAndThursday, { now })).toEqual(['15-18']);
  });

  it('runs from midnight to midnight as the clocks go back and forward', () => {
    const hours = (week: string) =>
      plan(everyDay, { week: date(week) }).occurrences.map(({ days }) =>
        days?.start.until(days.end).total('hours'),
      );
    expect(hours('2026-10-19')).toEqual([24, 24, 24, 24, 24, 24, 25]);
    expect(hours('2026-03-23')).toEqual([24, 24, 24, 24, 24, 24, 23]);
  });
});

describe('the household’s time away (ADR-0038 §2, ADR-0005 §5)', () => {
  const away = [{ from: date('2026-10-12'), to: date('2026-10-15') }];
  const dates = (list: { date: Temporal.PlainDate }[]) => list.map((o) => o.date.day);

  it('skips a task whose days all fall in it', () => {
    const result = plan(everyDay, { away });
    expect(dates(result.skipped)).toEqual([12, 13, 14, 15]);
    expect(dates(result.occurrences)).toEqual([16, 17, 18]);
  });

  it('keeps one with a day at home left, and one that comes once', () => {
    expect(dates(plan(mondayAndThursday, { away }).skipped)).toEqual([12]);
    expect(dates(plan(mondayAndThursday, { away }).occurrences)).toEqual([15]);
    expect(plan(task('FREQ=WEEKLY;BYDAY=TU'), { away }).skipped).toEqual([]);
  });
});
