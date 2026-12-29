import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { frequencyRule, type Frequency } from './frequency';
import { occurrences, type Timing } from './occurrence';
import type { Schedule } from './schedule';
import { planWeek, type HouseholdCalendar } from './week';

// Invariants of occurrence windows over generated schedules, timings and households (TEST-1),
// including zones with daylight saving at midnight and in the southern hemisphere (TEST-2), and
// households that change their week start day (ADR-0006 §1).

const origin = Temporal.PlainDate.from('2026-01-01');
const day = fc.integer({ min: 0, max: 2 * 366 }).map((n) => origin.add({ days: n }));
const frequency = fc.constantFrom<Frequency>(
  'weekly',
  'biweekly',
  'monthly',
  'tri-monthly',
  'yearly',
);
const schedule: fc.Arbitrary<Schedule> = fc.record({
  rules: fc.array(
    fc
      .record({ frequency, start: day })
      .map(({ frequency, start }) => frequencyRule(frequency, start)),
    { maxLength: 2 },
  ),
  extraDates: fc.array(day, { maxLength: 3 }),
  exceptionDates: fc.array(day, { maxLength: 2 }),
});
type Weekday = HouseholdCalendar['weekStartDay'];
const weekday = fc.constantFrom<Weekday>(1, 2, 3, 4, 5, 6, 7);
const calendar: fc.Arbitrary<HouseholdCalendar> = fc
  .tuple(
    fc.constantFrom(
      'Europe/Brussels',
      'America/New_York',
      'America/Santiago',
      'Australia/Sydney',
      'Asia/Kolkata',
      'UTC',
    ),
    weekday,
    fc.option(fc.tuple(weekday, day), { nil: undefined }),
  )
  .map(([timeZone, weekStartDay, change]) => {
    if (!change || change[0] === weekStartDay) return { timeZone, weekStartDay };
    const [previous, near] = change;
    const from = near.subtract({ days: (near.dayOfWeek - previous + 7) % 7 });
    return { timeZone, weekStartDay, change: { from, previous } };
  });
const plainTime = fc
  .record({ hour: fc.integer({ min: 0, max: 23 }), minute: fc.constantFrom(0, 15, 30, 45) })
  .map((t) => Temporal.PlainTime.from(t));
const fixed: fc.Arbitrary<Timing> = fc
  .record({
    fromDay: fc.integer({ min: -2, max: 0 }),
    from: plainTime,
    extraDays: fc.integer({ min: 1, max: 2 }),
    to: plainTime,
  })
  .map(({ fromDay, from, extraDays, to }) => ({
    kind: 'fixed',
    from: { dayOffset: fromDay, time: from },
    to: { dayOffset: fromDay + extraDays, time: to },
  }));
/** From one time to a later one on the night of a date: the shortest windows, at any hour. */
const short: fc.Arbitrary<Timing> = fc
  .tuple(plainTime, plainTime)
  .filter(([a, b]) => !a.equals(b))
  .map(([a, b]) => {
    const [from, to] = Temporal.PlainTime.compare(a, b) < 0 ? [a, b] : [b, a];
    return {
      kind: 'fixed',
      from: { dayOffset: 0, time: from },
      to: { dayOffset: 0, time: to },
    };
  });
const timing: fc.Arbitrary<Timing> = fc.oneof(
  fc.constant<Timing>({ kind: 'flexible' }),
  fc.constant<Timing>({ kind: 'floating' }),
  fixed,
  short,
);
const range = fc
  .tuple(day, fc.integer({ min: 0, max: 120 }))
  .map(([from, days]): [Temporal.PlainDate, Temporal.PlainDate] => [from, from.add({ days })]);

/** Around the nights summer time begins, in zones where it does so at different hours. */
const spring = fc
  .constantFrom(
    ['Europe/Brussels', '2027-03-28'],
    ['America/New_York', '2027-03-14'],
    ['America/Santiago', '2026-09-06'],
    ['Australia/Sydney', '2026-10-04'],
    ['Australia/Lord_Howe', '2026-10-04'],
  )
  .map(([timeZone = '', night = '']) => ({ timeZone, night: Temporal.PlainDate.from(night) }));

describe('occurrence window invariants (ADR-0004 §4, §6)', () => {
  it('leaves something of every window on the night summer time begins, never more than its length', async () => {
    await fc.assert(
      fc.property(spring, short, ({ timeZone, night }, t) => {
        if (t.kind !== 'fixed') return;
        const dates = { rules: [], extraDates: [night], exceptionDates: [] };
        const [only] = occurrences(dates, t, night, night, { timeZone, weekStartDay: 1 });
        const lasts = only?.window.start.until(only.window.end).total('minutes') ?? 0;
        expect(lasts).toBeGreaterThan(0);
        expect(lasts).toBeLessThanOrEqual(t.from.time.until(t.to.time).total('minutes'));
      }),
      { numRuns: 1000 },
    );
  });

  it('gives every occurrence a window that ends after it starts', async () => {
    await fc.assert(
      fc.property(schedule, timing, range, calendar, (s, t, [from, to], c) => {
        for (const { window } of occurrences(s, t, from, to, c)) {
          expect(Temporal.ZonedDateTime.compare(window.start, window.end)).toBe(-1);
        }
      }),
    );
  });

  it('places flexible and floating windows on whole plan weeks, starting with the date’s week, or the next for a floating one after seven days of it', async () => {
    await fc.assert(
      fc.property(
        schedule,
        fc.constantFrom<Timing>({ kind: 'flexible' }, { kind: 'floating' }),
        range,
        calendar,
        (s, t, [from, to], c) => {
          for (const { date, window } of occurrences(s, t, from, to, c)) {
            const start = window.start.toPlainDate();
            const end = window.end.toPlainDate();
            const week = planWeek(date, c);
            const isLate = week.start.until(date, { largestUnit: 'days' }).days >= 7;
            const own = t.kind === 'floating' && isLate ? planWeek(week.end, c) : week;
            expect(start.equals(own.start)).toBe(true);
            expect(planWeek(end, c).start.equals(end)).toBe(true);
            if (t.kind === 'flexible') expect(end.equals(own.end)).toBe(true);
            else expect(Temporal.PlainDate.compare(end, own.end)).toBeGreaterThanOrEqual(0);
          }
        },
      ),
    );
  });

  it('leaves no plan week between a floating occurrence and the next a rule gives, also when the day changed since (ADR-0006 §1)', async () => {
    await fc.assert(
      fc.property(day, calendar, fc.integer({ min: 0, max: 9 }), (start, c, weeks) => {
        if (!c.change) return;
        const { from, previous } = c.change;
        const before = { timeZone: c.timeZone, weekStartDay: previous };
        const s: Schedule = {
          rules: [frequencyRule('monthly', start)],
          extraDates: [],
          exceptionDates: [],
        };
        const until = from.add({ weeks });
        const then = occurrences(s, { kind: 'floating' }, start, until, before);
        const now = occurrences(s, { kind: 'floating' }, start, until, c);
        now.forEach(({ date, window }, i) => {
          const next = now[i + 1];
          if (next) {
            const gap = Temporal.ZonedDateTime.compare(next.window.start, window.end);
            // In a month without its day, the next comes after the month its window is limited to
            // (ADR-0004 §4, clarification), as from 29 January to 1 March: a week can lie between.
            const isWithinMonth =
              Temporal.PlainDate.compare(next.date, date.add({ months: 1 })) <= 0;
            if (isWithinMonth) expect(gap).toBe(0);
            else expect(gap).toBeGreaterThanOrEqual(0);
          }
          // One that could still wait for a week from the change on still has one.
          const endedOn = then[i]?.window.end.toPlainDate();
          if (endedOn && Temporal.PlainDate.compare(endedOn, from) > 0)
            expect(Temporal.PlainDate.compare(window.end.toPlainDate(), from)).toBeGreaterThan(0);
        });
      }),
      {
        examples: [
          [
            Temporal.PlainDate.from('2027-01-29'),
            {
              timeZone: 'Europe/Brussels',
              weekStartDay: 4,
              change: { from: Temporal.PlainDate.from('2027-03-01'), previous: 1 },
            },
            0,
          ],
        ],
      },
    );
  });

  it('never floats into the week of the next occurrence, unless they share a week', async () => {
    await fc.assert(
      fc.property(schedule, range, calendar, (s, [from, to], c) => {
        const list = occurrences(s, { kind: 'floating' }, from, to, c);
        list.forEach(({ window }, i) => {
          const next = list[i + 1];
          if (!next) return;
          const sameWeek = next.window.start.equals(window.start);
          if (!sameWeek)
            expect(
              Temporal.ZonedDateTime.compare(window.end, next.window.start),
            ).toBeLessThanOrEqual(0);
        });
      }),
    );
  });

  it('starts a fixed window at its local time, or later only when that time does not exist', async () => {
    await fc.assert(
      fc.property(schedule, fixed, range, calendar, (s, t, [from, to], c) => {
        if (t.kind !== 'fixed') return;
        for (const { date, window } of occurrences(s, t, from, to, c)) {
          const local = window.start.toPlainDateTime();
          const wanted = date.add({ days: t.from.dayOffset }).toPlainDateTime(t.from.time);
          const shift = wanted.until(local).total('minutes');
          expect(shift).toBeGreaterThanOrEqual(0);
          expect(shift).toBeLessThanOrEqual(60);
        }
      }),
    );
  });
});
