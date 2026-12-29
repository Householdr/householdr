import { describe, expect, it } from 'vitest';
import type { PlannedOccurrence } from '../allocation/units';
import type { Timing } from '../schedules/occurrence';
import type { HouseholdCalendar } from '../schedules/week';
import {
  averageWeeklyMinutes,
  goneDays,
  weekOccurrences,
  type PlanTask,
  type WeekInput,
} from './week-occurrences';

const date = (iso: string) => Temporal.PlainDate.from(iso);
const time = (iso: string) => Temporal.PlainTime.from(iso);
const at = (iso: string) => Temporal.ZonedDateTime.from(`${iso}[Europe/Brussels]`);
const instant = (iso: string) => at(iso).toInstant();
const brussels: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };

const flexible: Timing = { kind: 'flexible' };
const floating: Timing = { kind: 'floating' };
const evening: Timing = {
  kind: 'fixed',
  from: { dayOffset: 0, time: time('18:00') },
  to: { dayOffset: 0, time: time('22:00') },
};
const binOut: Timing = {
  kind: 'fixed',
  from: { dayOffset: -1, time: time('18:00') },
  to: { dayOffset: 0, time: time('07:00') },
};
const task = (
  id: string,
  duration: number,
  rrule: string,
  timing: Timing,
  onMiss: PlanTask['onMiss'] = 'roll over',
): PlanTask => ({
  id,
  duration,
  onMiss,
  recurrence: {
    kind: 'schedule',
    schedule: { rules: [{ rrule, start: date('2026-01-01') }], extraDates: [], exceptionDates: [] },
    timing,
  },
});
const dishes = task('dishes', 30, 'FREQ=DAILY', evening);
const vacuum = task('vacuum', 45, 'FREQ=WEEKLY;BYDAY=WE', flexible);
const bins = task('bins', 5, 'FREQ=WEEKLY;BYDAY=TU', binOut, 'lapse');
const bathroom = task('bathroom', 40, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', flexible);
const fridge = task('fridge', 60, 'FREQ=MONTHLY;BYMONTHDAY=1', floating);
const filter = task('filter', 60, 'FREQ=MONTHLY;BYMONTHDAY=15', floating);
const oneOff = (
  id: string,
  day: string,
  deadline?: string,
  onMiss: PlanTask['onMiss'] = 'roll over',
): PlanTask => ({
  id,
  duration: 60,
  onMiss,
  recurrence: {
    kind: 'oneOff',
    date: date(day),
    ...(deadline ? { deadline: date(deadline) } : {}),
  },
});
const oven = (lastDone?: string): PlanTask => ({
  id: 'oven',
  duration: 50,
  onMiss: 'roll over',
  recurrence: {
    kind: 'sinceLastDone',
    every: { count: 6, unit: 'weeks' },
    start: date('2026-01-01'),
    ...(lastDone ? { lastDone: date(lastDone) } : {}),
  },
});
const rolled = (id: string, taskId: string, day: string): PlannedOccurrence => ({
  id,
  task: taskId,
  date: date(day),
  window: { start: at(`${day}T00:00`), end: at(`${day}T23:00`) },
});
const away = (from: string, to: string) => ({ from: date(from), to: date(to) });

// Week of Monday 12 October 2026.
const plan = (input: Partial<WeekInput>) =>
  weekOccurrences({
    week: date('2026-10-14'),
    calendar: brussels,
    tasks: [],
    open: [],
    placedEarlier: new Set(),
    away: [],
    ...input,
  });
const ids = (input: Partial<WeekInput>) => plan(input).occurrences.map((o) => o.id);
const shown = (o: PlannedOccurrence | undefined) =>
  o && [o.window.start.toPlainDateTime().toString(), o.window.end.toPlainDateTime().toString()];
const week = ['2026-10-12T00:00:00', '2026-10-19T00:00:00'];

describe('weekOccurrences, due this week (ADR-0001 §7 step 1)', () => {
  it('plans the dates of the week, each with its window', () => {
    const result = plan({ tasks: [vacuum, bins] });
    expect(result.occurrences.map((o) => [o.id, ...(shown(o) ?? [])])).toEqual([
      ['vacuum@2026-10-14', ...week],
      ['bins@2026-10-13', '2026-10-12T18:00:00', '2026-10-13T07:00:00'],
    ]);
    expect(result.planned).toBe(true);
  });

  it('plans a daily task seven times', () => {
    expect(ids({ tasks: [dishes] })).toHaveLength(7);
  });

  it('plans a one-off task in the week of its date', () => {
    expect(ids({ tasks: [oneOff('shelf', '2026-10-15')] })).toEqual(['shelf@2026-10-15']);
    expect(ids({ tasks: [oneOff('shelf', '2026-10-22')] })).toEqual([]);
  });
});

describe('weekOccurrences, done ahead (ADR-0002 §4, clarification)', () => {
  it('leaves out what is done already, and nothing else', () => {
    const done = new Set(['vacuum@2026-10-14', 'fridge@2026-10-01', 'shelf@2026-10-15']);
    const tasks = [vacuum, bins, fridge, oneOff('shelf', '2026-10-15')];
    expect(ids({ tasks, done })).toEqual(['bins@2026-10-13']);
  });
});

describe('weekOccurrences, "since last done" (ADR-0004 §8)', () => {
  it('plans the one open occurrence in the week it is due, and while it is overdue', () => {
    expect(ids({ tasks: [oven('2026-09-03')] })).toEqual(['oven@2026-10-15']);
    expect(ids({ tasks: [oven('2026-08-20')] })).toEqual(['oven@2026-10-01']);
    expect(ids({ tasks: [oven('2026-09-10')] })).toEqual([]);
  });

  it('plans it a day later when its day had one that is done already', () => {
    const [done, recurrence] = [oven('2026-09-03'), oven('2026-09-03').recurrence];
    if (recurrence.kind !== 'sinceLastDone') throw new Error('Not an interval');
    const again = { ...done, recurrence: { ...recurrence, closed: new Set(['2026-10-15']) } };
    expect(ids({ tasks: [again] })).toEqual(['oven@2026-10-16']);
  });

  it('closes any other one that is still open as missed, as it is done since', () => {
    const open = [
      rolled('oven@2026-10-01', 'oven', '2026-10-01'),
      rolled('oven@2026-10-15', 'oven', '2026-10-15'),
    ];
    const result = plan({ tasks: [oven('2026-09-03')], open });
    expect(result.occurrences.map((o) => o.id)).toEqual(['oven@2026-10-15']);
    expect(result.missed).toEqual(['oven@2026-10-01']);
  });

  it('gives it the whole week', () => {
    expect(shown(plan({ tasks: [oven('2026-08-20')] }).occurrences[0])).toEqual(week);
  });
});

describe('weekOccurrences, rolled over (ADR-0002 §2, clarification)', () => {
  it('keeps a rolled-over occurrence open across the whole week', () => {
    const result = plan({
      tasks: [bathroom],
      open: [rolled('bathroom@2026-10-09', 'bathroom', '2026-10-09')],
    });
    expect(result.occurrences.map((o) => [o.id, ...(shown(o) ?? [])])).toEqual([
      ['bathroom@2026-10-09', ...week],
    ]);
    expect(result.missed).toEqual([]);
  });

  it('closes it as missed when the task has a new occurrence this week', () => {
    const result = plan({
      tasks: [vacuum],
      open: [rolled('vacuum@2026-10-07', 'vacuum', '2026-10-07')],
    });
    expect(result.occurrences.map((o) => o.id)).toEqual(['vacuum@2026-10-14']);
    expect(result.missed).toEqual(['vacuum@2026-10-07']);
  });
});

describe('weekOccurrences, lapsing (ADR-0002 §2, clarifications)', () => {
  it('closes a lapsing occurrence as missed once its window has ended', () => {
    const lastWeeksBin = {
      id: 'bins@2026-10-06',
      task: 'bins',
      date: date('2026-10-06'),
      window: { start: at('2026-10-05T18:00'), end: at('2026-10-06T07:00') },
    };
    const result = plan({ tasks: [bins], open: [lastWeeksBin] });
    expect(result.missed).toEqual(['bins@2026-10-06']);
    expect(result.occurrences.map((o) => o.id)).toEqual(['bins@2026-10-13']);
  });

  it('lets each one-off task roll over or lapse, as whoever added it chose', () => {
    const shelf = oneOff('shelf', '2026-10-08');
    const parcel = oneOff('parcel', '2026-10-08', undefined, 'lapse');
    const lastWeek = { start: at('2026-10-05T00:00'), end: at('2026-10-12T00:00') };
    const result = plan({
      tasks: [shelf, parcel],
      open: [
        { id: 'shelf@2026-10-08', task: 'shelf', date: date('2026-10-08'), window: lastWeek },
        { id: 'parcel@2026-10-08', task: 'parcel', date: date('2026-10-08'), window: lastWeek },
      ],
    });
    expect(result.occurrences.map((o) => [o.id, ...(shown(o) ?? [])])).toEqual([
      ['shelf@2026-10-08', ...week],
    ]);
    expect(result.missed).toEqual(['parcel@2026-10-08']);
  });

  it('keeps a lapsing one-off in the pool until its deadline', () => {
    // Placed in the week of 5 October, to be done by Wednesday 21 October.
    const paint = oneOff('paint', '2026-10-05', '2026-10-21', 'lapse');
    const open = [
      {
        id: 'paint@2026-10-05',
        task: 'paint',
        date: date('2026-10-05'),
        window: { start: at('2026-10-05T00:00'), end: at('2026-10-22T00:00') },
      },
    ];
    const input = { tasks: [paint], open, placedEarlier: new Set(['paint@2026-10-05']) };
    expect(shown(plan(input).occurrences[0])).toEqual(week);
    expect(shown(plan({ ...input, week: date('2026-10-19') }).occurrences[0])).toEqual([
      '2026-10-19T00:00:00',
      '2026-10-22T00:00:00',
    ]);
    expect(plan({ ...input, week: date('2026-10-26') }).missed).toEqual(['paint@2026-10-05']);
  });

  it('rejects an open occurrence of an unknown task', () => {
    expect(() => plan({ open: [rolled('gone@2026-10-09', 'gone', '2026-10-09')] })).toThrow(
      RangeError,
    );
  });
});

describe('weekOccurrences, household away (ADR-0005 §5, clarification)', () => {
  it('plans nothing for a week entirely away', () => {
    expect(plan({ tasks: [dishes, vacuum], away: [away('2026-10-10', '2026-10-20')] })).toEqual({
      planned: false,
      occurrences: [],
      missed: [],
      neverPlanned: [],
      skipped: [],
    });
  });

  it('also when away periods together cover the week', () => {
    const halves = [away('2026-10-12', '2026-10-15'), away('2026-10-16', '2026-10-18')];
    expect(plan({ tasks: [dishes], away: halves }).planned).toBe(false);
  });

  it('skips occurrences whose whole window is away, and plans the rest', () => {
    const result = plan({
      tasks: [dishes, vacuum, bins],
      away: [away('2026-10-12', '2026-10-14')],
    });
    expect(result.skipped.map((o) => o.id)).toEqual([
      'bins@2026-10-13',
      'dishes@2026-10-12',
      'dishes@2026-10-13',
      'dishes@2026-10-14',
    ]);
    expect(result.occurrences.map((o) => o.id)).toEqual([
      'vacuum@2026-10-14',
      'dishes@2026-10-15',
      'dishes@2026-10-16',
      'dishes@2026-10-17',
      'dishes@2026-10-18',
    ]);
  });

  it('still plans a bin put out the evening before the household leaves', () => {
    const result = plan({ tasks: [bins], away: [away('2026-10-13', '2026-10-14')] });
    expect(result.occurrences.map((o) => o.id)).toEqual(['bins@2026-10-13']);
  });
});

describe('weekOccurrences, a week planned once it has begun (ADR-0007 §3)', () => {
  // Thursday 15 October: Monday to Wednesday are gone, as for a household that starts now.
  const now = instant('2026-10-15T00:00');

  it('plans none of a schedule’s dates already gone, unlike days the household is away', () => {
    const result = plan({ tasks: [dishes, vacuum, bins], now });
    expect(result.occurrences.map((o) => o.id)).toEqual([
      'dishes@2026-10-15',
      'dishes@2026-10-16',
      'dishes@2026-10-17',
      'dishes@2026-10-18',
    ]);
    expect(result).toMatchObject({ planned: true, missed: [], skipped: [] });
    // Away instead, Wednesday's vacuuming is planned in the days at home (ADR-0005 §5).
    expect(ids({ tasks: [vacuum], away: [away('2026-10-12', '2026-10-14')] })).toEqual([
      'vacuum@2026-10-14',
    ]);
  });

  it('fills the days left with floating work up to the average times the days left ÷ 7', () => {
    // Four days of dishes, 120 minutes, against about 224 × 4 / 7 ≈ 128.
    expect(ids({ tasks: [dishes, fridge], now })).toContain('fridge@2026-10-01');
    // With an hour of painting it is 180, over the target, so the fridge waits for a later week.
    expect(ids({ tasks: [dishes, fridge, oneOff('paint', '2026-10-16')], now })).not.toContain(
      'fridge@2026-10-01',
    );
  });

  it('keeps a one-off task, and a "since last done" chore whose clock gone days don’t pause', () => {
    expect(ids({ tasks: [oneOff('shelf', '2026-10-13'), oven('2026-09-02')], now })).toEqual([
      'oven@2026-10-14',
      'shelf@2026-10-13',
    ]);
    // Days the household is away do move its due date on (ADR-0004 §8, ADR-0005 §5).
    expect(
      ids({ tasks: [oven('2026-09-02')], away: [away('2026-10-12', '2026-10-14')] }),
    ).not.toContain('oven@2026-10-14');
  });

  it('plans a week as usual on its first day, or before it', () => {
    const tasks = [dishes, vacuum, bins, fridge];
    const usual = ids({ tasks });
    expect(ids({ tasks, now: instant('2026-10-12T00:00') })).toEqual(usual);
    expect(ids({ tasks, now: instant('2026-10-01T00:00') })).toEqual(usual);
  });

  it('leaves out what closed before it is made, and keeps a window that is still open', () => {
    const daily = task('bins', 5, 'FREQ=DAILY', binOut);
    const tasks = [daily, dishes, vacuum, oven('2026-09-02')];
    const from = (moment: string) => ids({ tasks, now: instant(moment) });
    const rest = ['oven@2026-10-14', 'bins@2026-10-16', 'dishes@2026-10-15'];
    expect(from('2026-10-15T06:59')).toEqual(expect.arrayContaining(['bins@2026-10-15', ...rest]));
    expect(from('2026-10-15T07:00')).toEqual(expect.arrayContaining(rest));
    expect(from('2026-10-15T07:00')).not.toContain('bins@2026-10-15');
    // Also on the week's first day, when no day is gone. What can be done all week stays.
    expect(from('2026-10-12T22:00')).toEqual(expect.arrayContaining(['vacuum@2026-10-14']));
    expect(from('2026-10-12T22:00')).not.toContain('dishes@2026-10-12');
    expect(plan({ tasks: [daily], now })).toMatchObject({ missed: [], skipped: [] });
  });

  it('leaves out a one-off task whose deadline has passed', () => {
    const tasks = [oneOff('parcel', '2026-10-13', '2026-10-14')];
    expect(ids({ tasks, now: instant('2026-10-14T23:59') })).toEqual(['parcel@2026-10-13']);
    expect(plan({ tasks, now })).toMatchObject({ occurrences: [], missed: [], skipped: [] });
  });

  it('closes a lapsing occurrence of the week before once its window has ended', () => {
    const open = [
      {
        ...rolled('bins@2026-10-11', 'bins', '2026-10-11'),
        window: { start: at('2026-10-11T18:00'), end: at('2026-10-12T12:00') },
      },
    ];
    const on = (moment: string) => plan({ tasks: [bins], open, now: instant(moment) }).missed;
    expect(on('2026-10-12T11:59')).toEqual([]);
    expect(on('2026-10-12T12:00')).toEqual(['bins@2026-10-11']);
  });

  it('plans nothing when the household is away for the days left, or the week is over', () => {
    const awayLeft = [away('2026-10-15', '2026-10-20')];
    expect(plan({ tasks: [dishes], now, away: awayLeft }).planned).toBe(false);
    expect(plan({ tasks: [dishes], now: instant('2026-10-19T00:00') }).planned).toBe(false);
  });
});

describe('goneDays (ADR-0007 §3)', () => {
  const thisWeek = { start: date('2026-10-12'), end: date('2026-10-19') };
  const shownDays = (days: ReturnType<typeof goneDays>) =>
    days.map((d) => [d.from.toString(), d.to.toString()]);

  it('is the days of the week before today', () => {
    expect(shownDays(goneDays(thisWeek, date('2026-10-15')))).toEqual([
      ['2026-10-12', '2026-10-14'],
    ]);
    expect(shownDays(goneDays(thisWeek, date('2026-10-18')))).toEqual([
      ['2026-10-12', '2026-10-17'],
    ]);
  });

  it('is none on its first day or before, and all of it once it is over', () => {
    expect(goneDays(thisWeek, date('2026-10-12'))).toEqual([]);
    expect(goneDays(thisWeek, date('2026-10-02'))).toEqual([]);
    expect(shownDays(goneDays(thisWeek, date('2026-10-25')))).toEqual([
      ['2026-10-12', '2026-10-18'],
    ]);
  });
});

describe('weekOccurrences, floating (ADR-0004 §4, clarification)', () => {
  // Daily dishes (210 minutes a week) against an average of (30 × 365 + 60 × 12) / 52 ≈ 224.
  it('places a floating occurrence in a quiet week, for this week only', () => {
    const result = plan({ tasks: [dishes, fridge] });
    const placed = result.occurrences.find((o) => o.task === 'fridge');
    expect(placed?.id).toBe('fridge@2026-10-01');
    expect(shown(placed)).toEqual(week);
  });

  it('waits in a busy week, until the last week of its window', () => {
    const busy = { tasks: [dishes, fridge, oneOff('paint', '2026-10-13')] };
    expect(ids(busy)).not.toContain('fridge@2026-10-01');
    // Its window runs from the week of 28 September to the week of the next one, 26 October.
    expect(
      ids({
        ...busy,
        week: date('2026-10-21'),
        tasks: [dishes, fridge, oneOff('paint', '2026-10-20')],
      }),
    ).toContain('fridge@2026-10-01');
  });

  it('is placed before a household-away period that covers the rest of its window', () => {
    const busy = { tasks: [dishes, fridge, oneOff('paint', '2026-10-13')] };
    expect(ids({ ...busy, away: [away('2026-10-19', '2026-10-25')] })).toContain(
      'fridge@2026-10-01',
    );
  });

  it('follows its on-miss policy when it waited for a week that then got no plan (ADR-0005 §5)', () => {
    // It waited in the week of 12 October for that of the 19th, its last, for which the household
    // turned out to be away: the week of the 26th is the first with a plan again.
    const back = (onMiss: PlanTask['onMiss'], input: Partial<WeekInput> = {}) => {
      const { occurrences, missed, neverPlanned } = plan({
        week: date('2026-10-26'),
        tasks: [dishes, { ...fridge, onMiss }, oneOff('paint', '2026-10-27')],
        plannedUntil: date('2026-10-19'),
        away: [away('2026-10-19', '2026-10-25')],
        ...input,
      });
      expect(missed).toEqual([]);
      const planned = occurrences.map((o) => o.id).filter((id) => id.startsWith('fridge'));
      return { planned, missed: neverPlanned.map((o) => o.id) };
    };
    const waited = 'fridge@2026-10-01';
    expect(back('roll over')).toEqual({ planned: [waited], missed: [] });
    expect(back('lapse')).toEqual({ planned: [], missed: [waited] });
    // The next one replaces it, back only in the last week of that one.
    const later = { week: date('2026-11-23'), away: [away('2026-10-19', '2026-11-22')] };
    expect(back('roll over', later)).toEqual({
      planned: ['fridge@2026-11-01'],
      missed: [waited],
    });
    // It replaces an older one, and only one of a task is planned.
    const older = rolled('fridge@2026-09-01', 'fridge', '2026-09-01');
    const both = plan({
      week: date('2026-10-26'),
      tasks: [dishes, fridge, oneOff('paint', '2026-10-27')],
      open: [older],
      placedEarlier: new Set([older.id]),
      plannedUntil: date('2026-10-19'),
    });
    expect(both.occurrences.filter((o) => o.task === 'fridge').map((o) => o.id)).toEqual([waited]);
    expect(both).toMatchObject({ missed: [older.id], neverPlanned: [] });
    // One that was planned, or whose whole window got no plan, isn't one of those.
    const none = { planned: [], missed: [] };
    expect(back('lapse', { placedEarlier: new Set([waited]) })).toEqual(none);
    expect(back('lapse', { plannedUntil: date('2026-09-28') })).toEqual(none);
  });

  it('fills a week partly away up to the average times its days at home ÷ 7', () => {
    // Away Monday to Wednesday (ADR-0005 §5), as before the first week's start (ADR-0007 §3): four
    // days of dishes, 120 minutes, against about 224 × 4 / 7 ≈ 128.
    const away3 = [away('2026-10-12', '2026-10-14')];
    expect(ids({ tasks: [dishes, fridge], away: away3 })).toContain('fridge@2026-10-01');
    // With an hour of painting it is 180, over the target, so the fridge waits; the full week's
    // 224 would have let it in.
    expect(
      ids({ tasks: [dishes, fridge, oneOff('paint', '2026-10-15')], away: away3 }),
    ).not.toContain('fridge@2026-10-01');
  });

  it('is never placed twice', () => {
    expect(
      ids({ tasks: [dishes, fridge], placedEarlier: new Set(['fridge@2026-10-01']) }),
    ).not.toContain('fridge@2026-10-01');
  });

  it('places the one whose window ends soonest first', () => {
    // The fridge's window ends on 26 October, the filter's on 9 November; only one fits.
    const placed = ids({ tasks: [dishes, filter, fridge] }).filter(
      (id) => !id.startsWith('dishes'),
    );
    expect(placed).toEqual(['fridge@2026-10-01']);
  });

  it('replaces a rolled-over occurrence of the same task when placed', () => {
    const result = plan({
      week: date('2026-10-21'),
      tasks: [fridge],
      open: [rolled('fridge@2026-09-01', 'fridge', '2026-09-01')],
    });
    expect(result.occurrences.map((o) => o.id)).toEqual(['fridge@2026-10-01']);
    expect(result.missed).toEqual(['fridge@2026-09-01']);
  });

  it('waits for its last week when there is no schedule to set an average', () => {
    expect(ids({ tasks: [oneOff('shelf', '2026-10-14', '2026-11-06')] })).toEqual([]);
    expect(
      ids({ week: date('2026-11-04'), tasks: [oneOff('shelf', '2026-10-14', '2026-11-06')] }),
    ).toEqual(['shelf@2026-10-14']);
  });

  it('floats a one-off task up to its deadline', () => {
    // Daily dishes alone: 210 minutes against an average of 30 × 365 / 52 ≈ 210.6.
    const shelf = oneOff('shelf', '2026-10-14', '2026-11-06');
    expect(ids({ tasks: [dishes, shelf] })).toContain('shelf@2026-10-14');
    expect(ids({ tasks: [dishes, oneOff('paint', '2026-10-13'), shelf] })).not.toContain(
      'shelf@2026-10-14',
    );
  });
});

describe('weekOccurrences, transition week (ADR-0006 §1, clarification)', () => {
  // Monday weeks until 12 October, then Thursday weeks (a ten-day transition week) or Friday weeks
  // (a four-day one).
  const change = { from: date('2026-10-12'), previous: 1 } as const;
  const toThursdays: HouseholdCalendar = { ...brussels, weekStartDay: 4, change };
  const toFridays: HouseholdCalendar = { ...brussels, weekStartDay: 5, change };

  it('plans every day of the transition week, then weeks from the new start day', () => {
    const transition = plan({ tasks: [dishes, vacuum], calendar: toThursdays });
    expect(transition.occurrences.filter((o) => o.task === 'dishes')).toHaveLength(10);
    expect(
      transition.occurrences
        .filter((o) => o.task === 'vacuum')
        .map((o) => [o.id, ...(shown(o) ?? [])]),
    ).toEqual([
      ['vacuum@2026-10-14', '2026-10-12T00:00:00', '2026-10-22T00:00:00'],
      ['vacuum@2026-10-21', '2026-10-12T00:00:00', '2026-10-22T00:00:00'],
    ]);
    const after = plan({
      tasks: [dishes, vacuum],
      calendar: toThursdays,
      week: date('2026-10-22'),
    });
    expect(after.occurrences.map((o) => o.date.toString())).toContain('2026-10-28');
    expect(after.occurrences.filter((o) => o.task === 'dishes')).toHaveLength(7);
  });

  it('fills the transition week with floating work up to the average times its days ÷ 7', () => {
    // Ten days: 300 minutes of dishes against (30 × 365 + 60 × 12) / 52 × 10 / 7 ≈ 321.
    expect(ids({ tasks: [dishes, fridge], calendar: toThursdays })).toContain('fridge@2026-10-01');
    // Four days: 120 minutes of dishes against about 128, but 165 with the vacuuming against about
    // (30 × 365 + 45 × 52 + 60 × 12) / 52 × 4 / 7 ≈ 154.
    expect(ids({ tasks: [dishes, fridge], calendar: toFridays })).toContain('fridge@2026-10-01');
    expect(ids({ tasks: [dishes, vacuum, fridge], calendar: toFridays })).not.toContain(
      'fridge@2026-10-01',
    );
  });

  it('looks ahead in plan weeks, so a transition week counts once', () => {
    // The week of 5 October is busy. The fridge's window ends with the Thursday week of 22
    // October; the transition week and that week are both away, so it is placed now.
    const busy = {
      tasks: [dishes, fridge, oneOff('paint', '2026-10-06')],
      calendar: toThursdays,
      week: date('2026-10-07'),
    };
    expect(ids(busy)).not.toContain('fridge@2026-10-01');
    expect(ids({ ...busy, away: [away('2026-10-12', '2026-10-28')] })).toContain(
      'fridge@2026-10-01',
    );
  });
});

describe('averageWeeklyMinutes (ADR-0004 §4, clarification)', () => {
  it('is the minutes the schedules produce in a typical week', () => {
    expect(
      averageWeeklyMinutes([dishes, fridge, oven(), oneOff('x', '2026-10-14')], date('2026-10-12')),
    ).toBeCloseTo((30 * 365 + 60 * 12 + (50 * 365) / 42) / 52, 9);
  });
});
