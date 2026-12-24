import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Weekday } from '../schedules/advanced';
import type { HouseholdCalendar } from '../schedules/week';
import { availabilityInWeek, availableWindows } from './availability';
import {
  datedPattern,
  homePatternProblem,
  nextTimesHere,
  placedFrom,
  wholeDaysAway,
  type HomePattern,
} from './home-pattern';

// The shapes a member's pattern can have (ADR-0005 §2, clarification), from examples and as an
// invariant (TEST-1).

const date = (iso: string) => Temporal.PlainDate.from(iso);
const time = (iso: string) => Temporal.PlainTime.from(iso);
const brussels: HouseholdCalendar = { timeZone: 'Europe/Brussels', weekStartDay: 1 };
/** A Thursday. */
const today = date('2026-10-08');

const weekend = {
  kind: 'week',
  fromDay: 5,
  from: time('18:00'),
  toDay: 7,
  to: time('18:00'),
} as const;
/** Every other week, from Friday 9 October to the Friday after. */
const coParenting = {
  kind: 'fortnight',
  start: date('2026-10-09'),
  from: time('18:00'),
  toDay: 5,
  to: time('18:00'),
} as const;
const mondaysAndThursdays = {
  kind: 'days',
  days: [4, 1],
  from: time('08:00'),
  to: time('20:00'),
} as const;

const next = (pattern: HomePattern, count: number, from = today) =>
  nextTimesHere(pattern, from, count, brussels).map(({ start, end }) => [
    start.toPlainDateTime().toString({ smallestUnit: 'minute' }),
    end.toPlainDateTime().toString({ smallestUnit: 'minute' }),
  ]);

describe('datedPattern (ADR-0005 §2)', () => {
  it('has a weekend member here from Friday evening to Sunday evening', () => {
    expect(next(weekend, 2)).toEqual([
      ['2026-10-09T18:00', '2026-10-11T18:00'],
      ['2026-10-16T18:00', '2026-10-18T18:00'],
    ]);
  });

  it('has a co-parented child here every other week, at the same local time all year', () => {
    expect(next(coParenting, 3)).toEqual([
      ['2026-10-09T18:00', '2026-10-16T18:00'],
      ['2026-10-23T18:00', '2026-10-30T18:00'],
      ['2026-11-06T18:00', '2026-11-13T18:00'],
    ]);
  });

  it('places every other week by any day it starts on, before or after today', () => {
    for (const start of ['2026-09-25', '2026-10-09', '2026-10-23']) {
      expect(next({ ...coParenting, start: date(start) }, 1)).toEqual([
        ['2026-10-09T18:00', '2026-10-16T18:00'],
      ]);
    }
  });

  it('counts a time that began before the day it counts from', () => {
    expect(next(weekend, 1, date('2026-10-11'))).toEqual([
      ['2026-10-11T00:00', '2026-10-11T18:00'],
    ]);
    expect(next(coParenting, 1, date('2026-10-14'))).toEqual([
      ['2026-10-14T00:00', '2026-10-16T18:00'],
    ]);
  });

  it('has someone here on some days, up to the next day when it ends no later than it starts', () => {
    expect(next(mondaysAndThursdays, 2)).toEqual([
      ['2026-10-08T08:00', '2026-10-08T20:00'],
      ['2026-10-12T08:00', '2026-10-12T20:00'],
    ]);
    expect(next({ ...mondaysAndThursdays, from: time('20:00'), to: time('08:00') }, 2)).toEqual([
      ['2026-10-08T20:00', '2026-10-09T08:00'],
      ['2026-10-12T20:00', '2026-10-13T08:00'],
    ]);
    const allDay = { ...mondaysAndThursdays, from: time('00:00'), to: time('00:00') };
    expect(next(allDay, 1)).toEqual([['2026-10-08T00:00', '2026-10-09T00:00']]);
  });

  it('has someone here for a short time in the hour that summer time skips (ADR-0004 §6)', () => {
    const night = {
      ...mondaysAndThursdays,
      days: [6, 7],
      from: time('02:30'),
      to: time('03:15'),
    } as const;
    // Sunday 28 March 2027, when the clocks go from 02:00 to 03:00.
    expect(next(night, 3, date('2027-03-27'))).toEqual([
      ['2027-03-27T02:30', '2027-03-27T03:15'],
      ['2027-03-28T03:30', '2027-03-28T04:15'],
      ['2027-04-03T02:30', '2027-04-03T03:15'],
    ]);
  });

  it('runs over the end of the week, and up to a week less some hours', () => {
    expect(next({ ...weekend, toDay: 1 }, 1)).toEqual([['2026-10-09T18:00', '2026-10-12T18:00']]);
    expect(next({ ...weekend, toDay: 5, to: time('12:00') }, 2, date('2026-10-09'))).toEqual([
      ['2026-10-09T00:00', '2026-10-09T12:00'],
      ['2026-10-09T18:00', '2026-10-16T12:00'],
    ]);
  });
});

describe('placedFrom', () => {
  it('names the next day it starts on, today or within two weeks', () => {
    const start = (from: string, on: string) => {
      const placed = placedFrom({ ...coParenting, start: date(from) }, date(on));
      return placed.kind === 'fortnight' ? placed.start.toString() : undefined;
    };
    expect(start('2025-10-10', '2026-10-08')).toBe('2026-10-09');
    expect(start('2026-10-09', '2026-10-09')).toBe('2026-10-09');
    expect(start('2026-10-09', '2026-10-10')).toBe('2026-10-23');
    expect(start('2026-10-23', '2026-10-08')).toBe('2026-10-09');
    expect(placedFrom(weekend, today)).toBe(weekend);
  });
});

describe('homePatternProblem (ADR-0005 §2, clarification)', () => {
  const problem = (pattern: HomePattern) => homePatternProblem(pattern, today, brussels);

  it('takes each shape', () => {
    for (const pattern of [weekend, coParenting, mondaysAndThursdays]) {
      expect(problem(pattern)).toBeUndefined();
    }
  });

  it('needs some days, each once', () => {
    expect(problem({ ...mondaysAndThursdays, days: [] })).toBe('days');
    expect(problem({ ...mondaysAndThursdays, days: [1, 1] })).toBe('days');
  });

  it('takes a start up to two weeks before or after today', () => {
    const from = (iso: string) => problem({ ...coParenting, start: date(iso) });
    expect([from('2026-09-24'), from('2026-10-22')]).toEqual([undefined, undefined]);
    expect([from('2026-09-23'), from('2026-10-23')]).toEqual(['start', 'start']);
  });

  it('refuses one that is never away', () => {
    expect(problem({ ...weekend, toDay: 5 })).toBe('never-away');
    const everyDay = {
      ...mondaysAndThursdays,
      days: [1, 2, 3, 4, 5, 6, 7] as const,
      to: time('08:00'),
    };
    expect(problem(everyDay)).toBe('never-away');
    expect(problem({ ...everyDay, to: time('07:59') })).toBeUndefined();
  });
});

describe('wholeDaysAway (ADR-0018 §3)', () => {
  const away = (pattern: HomePattern, count: number) =>
    wholeDaysAway([datedPattern(pattern, today)], today, count, brussels).map(({ from, to }) => [
      from.toString(),
      to.toString(),
    ]);

  it('gives only the days someone isn’t here at all', () => {
    expect(away(weekend, 14)).toEqual([
      ['2026-10-08', '2026-10-08'],
      ['2026-10-12', '2026-10-15'],
      ['2026-10-19', '2026-10-21'],
    ]);
    expect(away(coParenting, 28)).toEqual([
      ['2026-10-08', '2026-10-08'],
      ['2026-10-17', '2026-10-22'],
      ['2026-10-31', '2026-11-04'],
    ]);
  });

  it('gives none to someone here part of every day, or without a pattern', () => {
    const evenings = { ...mondaysAndThursdays, days: [1, 2, 3, 4, 5, 6, 7] } as const;
    expect(away(evenings, 28)).toEqual([]);
    expect(wholeDaysAway([], today, 28, brussels)).toEqual([]);
  });
});

describe('pattern invariants (ADR-0005 §2)', () => {
  const weekday = fc.constantFrom<Weekday>(1, 2, 3, 4, 5, 6, 7);
  const clock = fc
    .record({ hour: fc.integer({ min: 0, max: 23 }), minute: fc.constantFrom(0, 30) })
    .map((t) => Temporal.PlainTime.from(t));
  const day = fc.integer({ min: 0, max: 700 }).map((n) => date('2026-01-01').add({ days: n }));
  const pattern: fc.Arbitrary<HomePattern> = fc.oneof(
    fc.record({
      kind: fc.constant('days' as const),
      days: fc.uniqueArray(weekday, { minLength: 1 }),
      from: clock,
      to: clock,
    }),
    fc.record({
      kind: fc.constant('week' as const),
      fromDay: weekday,
      from: clock,
      toDay: weekday,
      to: clock,
    }),
    fc.record({
      kind: fc.constant('fortnight' as const),
      start: day,
      from: clock,
      toDay: weekday,
      to: clock,
    }),
  );

  it('have someone here for some of the weeks summer time begins and ends in too', async () => {
    const zones = fc.constantFrom('Europe/Brussels', 'America/Santiago', 'Australia/Lord_Howe');
    await fc.assert(
      fc.property(pattern, zones, day, (p, timeZone, first) => {
        const calendar = { ...brussels, timeZone };
        const patterns = [datedPattern(p, first)];
        const parts = [1, 2].map((weeks) =>
          availabilityInWeek(
            { patterns, absences: [], unavailable: [] },
            first.add({ weeks }),
            calendar,
          ),
        );
        expect(Math.min(...parts)).toBeGreaterThanOrEqual(0);
        expect(Math.max(...parts)).toBeLessThanOrEqual(1);
        expect(Math.max(...parts)).toBeGreaterThan(0);
      }),
    );
  });

  it('have someone here some time in any two weeks, the same whichever day they count from', async () => {
    await fc.assert(
      fc.property(pattern, day, day, (p, first, other) => {
        const from = Temporal.PlainDate.compare(first, other) > 0 ? first : other;
        const here = (counted: Temporal.PlainDate, start: Temporal.PlainDate) => {
          const zoned = (d: Temporal.PlainDate) => d.toZonedDateTime('UTC');
          const range = { start: zoned(start), end: zoned(start.add({ days: 14 })) };
          const patterns = [datedPattern(p, counted)];
          return availableWindows({ patterns, absences: [], unavailable: [] }, range, {
            ...brussels,
            timeZone: 'UTC',
          }).map((w) => [w.start, w.end].map((at) => range.start.until(at).total('minutes')));
        };
        expect(here(first, from).length).toBeGreaterThan(0);
        expect(here(first, from)).toEqual(here(other, from));
        expect(here(first, from.add({ weeks: 2 }))).toEqual(here(first, from));
      }),
    );
  });
});
