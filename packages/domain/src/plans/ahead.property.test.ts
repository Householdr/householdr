import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Timing } from '../schedules/occurrence';
import type { AwayPeriod } from '../schedules/since-last-done';
import { planWeek, type HouseholdCalendar } from '../schedules/week';
import { nextAhead } from './ahead';
import { weekOccurrences, type PlanTask } from './week-occurrences';

// What can be done ahead is what a later plan would have (TEST-1): over generated tasks and time
// away, the next time is in the plan of the first week that can have it, unless it is done.

const brussels: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
const first = Temporal.PlainDate.from('2026-10-05');
const now = first.toZonedDateTime('Europe/Brussels').toInstant();
const evening: Timing = {
  kind: 'fixed',
  from: { dayOffset: 0, time: Temporal.PlainTime.from('18:00') },
  to: { dayOffset: 0, time: Temporal.PlainTime.from('22:00') },
};
const task = fc
  .record({
    rrule: fc.constantFrom(
      'FREQ=DAILY',
      'FREQ=WEEKLY;BYDAY=MO,TH',
      'FREQ=WEEKLY;BYDAY=SA',
      'FREQ=WEEKLY;INTERVAL=3;BYDAY=WE',
      'FREQ=MONTHLY;BYMONTHDAY=20',
    ),
    timing: fc.constantFrom<Timing>({ kind: 'flexible' }, evening),
  })
  .map(({ rrule, timing }): PlanTask => ({
    id: 'task',
    duration: 30,
    onMiss: 'roll over',
    recurrence: {
      kind: 'schedule',
      schedule: {
        rules: [{ rrule, start: Temporal.PlainDate.from('2026-01-07') }],
        extraDates: [],
        exceptionDates: [],
      },
      timing,
    },
  }));
const away = fc.array(
  fc
    .tuple(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 15 }))
    .map(([start, length]): AwayPeriod => {
      const from = first.add({ days: start });
      return { from, to: from.add({ days: length }) };
    }),
  { maxLength: 2 },
);

describe('doing ahead (ADR-0002 §4, clarification)', () => {
  it('takes the first occurrence later plans have, which they then leave out', async () => {
    await fc.assert(
      fc.property(task, away, (planned, periods) => {
        const week = planWeek(first, brussels);
        const next = nextAhead(planned, {
          ...{ week, calendar: brussels, away: periods, taken: new Set<string>(), now },
        });
        if (!next) throw new Error('No next time');
        const idsOf = (start: Temporal.PlainDate, done: string[]) =>
          weekOccurrences({
            week: start,
            calendar: brussels,
            tasks: [planned],
            open: [],
            placedEarlier: new Set(),
            done: new Set(done),
            away: periods,
          }).occurrences.map(({ id }) => id);
        const its = planWeek(next.date, brussels).start;
        for (let start = week.end; !start.equals(its); start = start.add({ weeks: 1 })) {
          expect(idsOf(start, [])).toEqual([]);
        }
        const [soonest, ...rest] = idsOf(its, []);
        expect(soonest).toBe(next.id);
        expect(idsOf(its, [next.id])).toEqual(rest);
      }),
    );
  });
});
