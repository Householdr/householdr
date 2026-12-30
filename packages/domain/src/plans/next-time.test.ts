import { describe, expect, it } from 'vitest';
import type { PlannedOccurrence } from '../allocation/units';
import type { AwayPeriod, Interval } from '../schedules/since-last-done';
import { planWeek, type HouseholdCalendar, type PlanWeek } from '../schedules/week';
import { nextTime } from './next-time';
import { occurrenceId, weekOccurrences, type SinceLastDoneRecurrence } from './week-occurrences';

// A chore counted from when it was last done, as its plans follow it (ADR-0004 §8, clarification).

const calendar: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const date = (day: string) => Temporal.PlainDate.from(day);
const week1 = planWeek(date('2026-10-12'), calendar);
const week2 = planWeek(date('2026-10-19'), calendar);
const everyDays = (count: number, lastDone?: string, closed: string[] = []) => ({
  kind: 'sinceLastDone' as const,
  every: { count, unit: 'days' as const },
  start: date('2026-10-12'),
  ...(lastDone && { lastDone: date(lastDone) }),
  closed: new Set(closed),
});
const open = (...days: string[]) => days.map((day) => ({ id: day, date: date(day) }));
const shown = (next: ReturnType<typeof nextTime>) => ({
  date: next.date.toString(),
  enters: next.enters.map((week) => week.start.toString()),
  leaves: next.leaves,
});
const plan = (week: PlanWeek, ...holds: string[]) => ({ week, holds: new Set(holds) });

describe('nextTime', () => {
  it('enters the plan of the week it falls in, also the one it was just done in', () => {
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-13', ['2026-10-12']),
      away: [],
      open: [],
      plans: [plan(week1, '2026-10-12')],
    });
    expect(shown(next)).toEqual({ date: '2026-10-16', enters: ['2026-10-12'], leaves: [] });
  });

  it('enters no plan before the week it falls in', () => {
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-17', ['2026-10-16']),
      away: [],
      open: [],
      plans: [plan(week1, '2026-10-16'), plan(week2, '2026-10-16')],
    });
    expect(shown(next)).toEqual({ date: '2026-10-20', enters: ['2026-10-19'], leaves: [] });
  });

  it('is carried over into the week after, whose plan was made early', () => {
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-13'),
      away: [],
      open: [],
      plans: [plan(week1), plan(week2)],
    });
    expect(shown(next).enters).toEqual(['2026-10-12', '2026-10-19']);
  });

  it('is on the next day at home while the household is away', () => {
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-13'),
      away: [{ from: date('2026-10-14'), to: date('2026-10-18') }],
      open: [],
      plans: [plan(week1)],
    });
    expect(shown(next)).toEqual({ date: '2026-10-21', enters: [], leaves: [] });
  });

  it('is a day later when its day had one that is done already, such as one done ahead', () => {
    // Due on Thursday, done on Monday, so due on Thursday again.
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-12', ['2026-10-15']),
      away: [],
      open: [],
      plans: [plan(week1, '2026-10-15')],
    });
    expect(shown(next)).toEqual({ date: '2026-10-16', enters: ['2026-10-12'], leaves: [] });
  });

  it('gives way to the one that is taken back, which is due again', () => {
    // Tuesday's was done and brought Friday's.
    const next = nextTime({
      recurrence: everyDays(3),
      away: [],
      open: open('2026-10-13', '2026-10-16'),
      plans: [plan(week1, '2026-10-13', '2026-10-16')],
      takenBack: '2026-10-13',
    });
    expect(shown(next)).toEqual({ date: '2026-10-13', enters: [], leaves: ['2026-10-16'] });
  });

  it('stays when an earlier one than the last is taken back', () => {
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-15', ['2026-10-15']),
      away: [],
      open: open('2026-10-12', '2026-10-18'),
      plans: [plan(week1, '2026-10-12', '2026-10-15', '2026-10-18')],
      takenBack: '2026-10-12',
    });
    expect(shown(next)).toEqual({ date: '2026-10-18', enters: [], leaves: [] });
    // It closes with its week.
    expect(next.closes).toEqual(['2026-10-12']);
  });

  it('gives way to an earlier one taken back when that is still to come', () => {
    // Thursday's was done on Monday, and Friday's on Tuesday, which brought Saturday's.
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-13', ['2026-10-16']),
      away: [],
      open: open('2026-10-15', '2026-10-17'),
      plans: [plan(week1, '2026-10-15', '2026-10-16', '2026-10-17')],
      takenBack: '2026-10-15',
    });
    expect(shown(next)).toEqual({ date: '2026-10-15', enters: [], leaves: ['2026-10-17'] });
    expect(next.closes).toEqual([]);
  });

  it('gives way to none that is due before it, when several are taken back', () => {
    // Monday's was done, and on the same day Wednesday's, Thursday's and Friday's, ahead.
    const next = nextTime({
      recurrence: everyDays(2, '2026-10-12', ['2026-10-12', '2026-10-15']),
      away: [],
      open: open('2026-10-14', '2026-10-16'),
      plans: [plan(week1, '2026-10-12', '2026-10-14', '2026-10-15', '2026-10-16')],
      takenBack: '2026-10-16',
    });
    expect(shown(next)).toEqual({ date: '2026-10-14', enters: [], leaves: ['2026-10-16'] });
  });

  it('is the first again once all are taken back, the last of them last', () => {
    const next = nextTime({
      recurrence: everyDays(2),
      away: [],
      open: open('2026-10-12', '2026-10-14', '2026-10-16'),
      plans: [plan(week1, '2026-10-12', '2026-10-14', '2026-10-16')],
      takenBack: '2026-10-16',
    });
    expect(shown(next)).toEqual({
      ...{ date: '2026-10-12', enters: [] },
      leaves: ['2026-10-14', '2026-10-16'],
    });
    expect(next.closes).toEqual([]);
  });

  it('is the one due first of those taken back, also when none of them is due now', () => {
    // Every 3 days, last done on Wednesday: Thursday's and Sunday's, done after that, are open again.
    const next = nextTime({
      recurrence: everyDays(3, '2026-10-14', ['2026-10-12', '2026-10-17']),
      away: [],
      open: open('2026-10-15', '2026-10-18'),
      plans: [plan(week1, '2026-10-12', '2026-10-15', '2026-10-17', '2026-10-18')],
      takenBack: '2026-10-18',
    });
    expect(shown(next)).toEqual({ date: '2026-10-15', enters: [], leaves: ['2026-10-18'] });
  });

  it('is the first day again when it was done before that and is taken back', () => {
    const next = nextTime({
      recurrence: { ...everyDays(1), start: date('2026-10-15') },
      away: [],
      open: open('2026-10-13', '2026-10-15'),
      plans: [plan(week1, '2026-10-13', '2026-10-15')],
      takenBack: '2026-10-15',
    });
    expect(shown(next)).toEqual({ date: '2026-10-15', enters: [], leaves: ['2026-10-13'] });
  });

  it('keeps the one taken back, whatever its interval is by now', () => {
    const next = nextTime({
      recurrence: everyDays(30, '2026-10-10'),
      away: [],
      open: open('2026-10-13'),
      plans: [plan(week1, '2026-10-13'), plan(week2)],
      takenBack: '2026-10-13',
    });
    expect(shown(next)).toEqual({ date: '2026-10-13', enters: ['2026-10-19'], leaves: [] });
  });
});

/**
 * How often a chore is done in 12 weeks that start on `week1`, when each time is done on the first
 * day from its due day on that `doneOn` takes. Each week's draft is made two days before it.
 */
function timesDone(
  every: Interval,
  start: string,
  doneOn: (day: Temporal.PlainDate) => boolean,
  away: AwayPeriod[] = [],
) {
  let recurrence: SinceLastDoneRecurrence = {
    kind: 'sinceLastDone',
    every,
    start: date(start),
    closed: new Set<string>(),
  };
  const held = new Map<string, { week: PlanWeek; holds: Map<string, PlannedOccurrence> }>();
  const openOnes = new Map<string, Temporal.PlainDate>();
  const draft = (week: PlanWeek) => {
    const { occurrences } = weekOccurrences({
      week: week.start,
      calendar,
      tasks: [{ id: 'chore', duration: 30, recurrence, onMiss: 'roll over' }],
      open: [],
      placedEarlier: new Set(),
      away,
    });
    held.set(week.start.toString(), { week, holds: new Map(occurrences.map((o) => [o.id, o])) });
    for (const o of occurrences) openOnes.set(o.id, o.date);
  };
  draft(week1);
  let done = 0;
  for (let i = 0; i < 12 * 7; i++) {
    const today = week1.start.add({ days: i });
    if (today.dayOfWeek === 6) draft(planWeek(today.add({ days: 2 }), calendar));
    const current = held.get(planWeek(today, calendar).start.toString());
    // Never two at once.
    expect(openOnes.size).toBeLessThanOrEqual(1);
    for (const [id, due] of [...openOnes]) {
      const late = Temporal.PlainDate.compare(due, today) <= 0;
      if (!current?.holds.has(id) || !late || !doneOn(today)) continue;
      done++;
      openOnes.delete(id);
      recurrence = {
        ...recurrence,
        lastDone: today,
        closed: new Set([...(recurrence.closed ?? []), due.toString()]),
      };
      const plans = [...held.values()].filter(
        ({ week }) => Temporal.PlainDate.compare(week.end, today) > 0,
      );
      const next = nextTime({
        recurrence,
        away,
        open: [],
        plans: plans.map(({ week, holds }) => ({
          week,
          holds: new Set(Array.from(holds.values(), (o) => o.date.toString())),
        })),
      });
      for (const week of next.enters) {
        const nextId = occurrenceId('chore', next.date);
        held.get(week.start.toString())?.holds.set(nextId, {
          id: nextId,
          task: 'chore',
          date: next.date,
          window: {
            start: week.start.toZonedDateTime(calendar.timeZone),
            end: week.end.toZonedDateTime(calendar.timeZone),
          },
        });
        openOnes.set(nextId, next.date);
      }
    }
  }
  return done;
}

describe('a chore over 12 weeks (ADR-0004 §8)', () => {
  const anyDay = () => true;
  const saturdays = (day: Temporal.PlainDate) => day.dayOfWeek === 6;

  it('comes back every 3 days', () => {
    expect(timesDone({ count: 3, unit: 'days' }, '2026-10-12', anyDay)).toBe(28);
  });

  it('comes back every day', () => {
    expect(timesDone({ count: 1, unit: 'days' }, '2026-10-12', anyDay)).toBe(84);
  });

  it('comes back every week when it is done on Saturdays', () => {
    expect(timesDone({ count: 1, unit: 'weeks' }, '2026-10-12', saturdays)).toBe(12);
    expect(timesDone({ count: 3, unit: 'days' }, '2026-10-12', saturdays)).toBe(12);
  });

  it('waits while the household is away', () => {
    const away = [{ from: date('2026-11-02'), to: date('2026-11-15') }];
    expect(timesDone({ count: 1, unit: 'weeks' }, '2026-10-12', saturdays, away)).toBe(10);
  });
});
