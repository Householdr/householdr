import { describe, expect, it } from 'vitest';
import { byPlace, isOverviewTime, overviewOf, placeOn, type OverviewTask } from './daily-overview';

// When a daily overview comes and what it counts (ADR-0014 §2, clarifications).

const timeZone = 'Europe/Brussels';
const at = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime(timeZone).toInstant();
const time = (text: string) => Temporal.PlainTime.from(text);
const day = Temporal.PlainDate.from('2026-10-13');

describe('isOverviewTime (ADR-0014 §2, clarification)', () => {
  it('is from its time on, up to an hour later, in the household’s time zone', () => {
    const comes = (now: string) => isOverviewTime(at(now), time('07:30'), timeZone);
    expect(comes('2026-10-13T07:29:59')).toBe(false);
    expect(comes('2026-10-13T07:30')).toBe(true);
    expect(comes('2026-10-13T08:29:59')).toBe(true);
    expect(comes('2026-10-13T08:30')).toBe(false);
    expect(isOverviewTime(at('2026-10-13T07:30'), time('07:30'), 'Europe/London')).toBe(false);
  });

  it('comes on the day the clock skips its time, and in the first of an hour that comes twice', () => {
    const skipped = (now: string) =>
      isOverviewTime(Temporal.Instant.from(now), time('02:30'), timeZone);
    expect(skipped('2026-03-29T01:29:59Z')).toBe(false);
    expect(skipped('2026-03-29T01:30:00Z')).toBe(true);
    expect(skipped('2026-10-25T00:30:00Z')).toBe(true);
    expect(skipped('2026-10-25T01:30:00Z')).toBe(false);
  });
});

describe('overviewOf (ADR-0014 §2, clarification, ADR-0046)', () => {
  const week = { start: at('2026-10-12T00:00'), end: at('2026-10-19T00:00') };
  /** One that belongs to its day alone, as one that comes every day. */
  const on = (id: string, date: string): OverviewTask => ({
    ...{ id, window: week, setTimes: false, waits: false, rollsUntil: null, dueOn: null },
    date: Temporal.PlainDate.from(date),
  });
  const fixed = (id: string, start: string, end: string): OverviewTask => ({
    ...{ id, setTimes: true, waits: false, rollsUntil: null, dueOn: null },
    date: Temporal.PlainDate.from('2026-10-01'),
    window: { start: at(start), end: at(end) },
  });
  /** One for any day until `end`, planned for `date` if it has a day. */
  const until = (id: string, end: string, date?: string): OverviewTask => ({
    ...{ id, setTimes: false, waits: true, rollsUntil: null, dueOn: null },
    window: { start: week.start, end: at(end) },
    date: date === undefined ? null : Temporal.PlainDate.from(date),
  });
  const overview = (tasks: OverviewTask[], away: { first: string; last: string }[] = []) =>
    overviewOf(tasks, day, {
      timeZone,
      away: away.map(({ first, last }) => ({
        from: Temporal.PlainDate.from(first),
        to: Temporal.PlainDate.from(last),
      })),
    });
  const counted = (...args: Parameters<typeof overview>) =>
    overview(...args).today.map(({ id }) => id);
  const later = (...args: Parameters<typeof overview>) => {
    const { later: found } = overview(...args);
    return found && { ...found, by: found.by.toString() };
  };

  it('counts one without set times on its own day only', () => {
    const tasks = [
      on('before', '2026-10-12'),
      on('today', '2026-10-13'),
      on('after', '2026-10-14'),
    ];
    expect(counted(tasks)).toEqual(['today']);
    expect(later(tasks)).toBeNull();
  });

  it('counts one at set times on each day its window has a part in', () => {
    expect(
      counted([
        fixed('ends at midnight', '2026-10-12T18:00', '2026-10-13T00:00'),
        fixed('ends today', '2026-10-12T18:00', '2026-10-13T07:00'),
        fixed('for days', '2026-10-12T18:00', '2026-10-15T07:00'),
        fixed('starts today', '2026-10-13T23:59', '2026-10-14T07:00'),
        fixed('starts at midnight', '2026-10-14T00:00', '2026-10-14T07:00'),
      ]),
    ).toEqual(['ends today', 'for days', 'starts today']);
  });

  it('counts those for any day apart, until the last day they can be done', () => {
    const tasks = [
      on('today', '2026-10-13'),
      until('one', '2026-10-19T00:00'),
      until('two', '2026-10-19T00:00'),
    ];
    expect(counted(tasks)).toEqual(['today']);
    expect(later(tasks)).toEqual({ count: 2, by: '2026-10-18', all: true, said: 'weekday' });
  });

  it('says the first of several last days, and leaves out what is over', () => {
    expect(
      later([
        until('all week', '2026-10-19T00:00'),
        until('until Thursday', '2026-10-16T00:00'),
        until('until yesterday', '2026-10-13T00:00'),
      ]),
    ).toEqual({ count: 2, by: '2026-10-15', all: false, said: 'weekday' });
    expect(later([until('until today', '2026-10-14T00:00')])).toMatchObject({
      ...{ by: '2026-10-13', said: 'today' },
    });
  });

  it('counts one with a day and a deadline once: today on its day, and apart on the others', () => {
    const planned = (date: string) => [until('parcel', '2026-10-16T00:00', date)];
    expect(counted(planned('2026-10-13'))).toEqual(['parcel']);
    expect(later(planned('2026-10-13'))).toBeNull();
    for (const date of ['2026-10-12', '2026-10-14']) {
      expect(counted(planned(date))).toEqual([]);
      expect(later(planned(date))).toMatchObject({ count: 1, by: '2026-10-15' });
    }
  });

  it('keeps one that rolls over until its week ends once its deadline has passed (ADR-0002 §2)', () => {
    const parcel = (end: string) => ({
      ...until('parcel', end, '2026-10-12'),
      rollsUntil: week.end,
    });
    expect(later([parcel('2026-10-14T00:00')])).toMatchObject({ by: '2026-10-13' });
    // Yesterday was its last day.
    expect(later([parcel('2026-10-13T00:00')])).toEqual({
      ...{ count: 1, by: '2026-10-18', all: true, said: 'weekday' },
    });
    expect(later([until('lapsing', '2026-10-13T00:00', '2026-10-12')])).toBeNull();
  });

  it('counts one counted from when it was last done from the day it is due (ADR-0004 §8)', () => {
    const due = (date: string) => ({
      ...until('laundry', '2026-10-19T00:00'),
      dueOn: Temporal.PlainDate.from(date),
    });
    expect(placeOn(due('2026-10-14'), day, timeZone)).toEqual({ in: 'later' });
    expect(later([due('2026-10-14')])).toBeNull();
    for (const date of ['2026-10-12', '2026-10-13']) {
      expect(later([due(date)])).toMatchObject({ count: 1, by: '2026-10-18' });
    }
  });

  it('says when a weekday alone isn’t enough, as in a longer week (ADR-0006 §1)', () => {
    expect(later([until('near', '2026-10-20T00:00')])).toMatchObject({ said: 'weekday' });
    expect(later([until('far', '2026-10-21T00:00')])).toMatchObject({ said: 'date' });
  });

  it('counts nothing on a day the household is away', () => {
    const tasks = [on('today', '2026-10-13'), until('any day', '2026-10-19T00:00')];
    const away = [{ first: '2026-10-13', last: '2026-10-13' }];
    expect(counted(tasks, away)).toEqual([]);
    expect(later(tasks, away)).toBeNull();
    expect(counted(tasks, [{ first: '2026-10-14', last: '2026-10-20' }])).toEqual(['today']);
  });

  it('goes by where each task stands that day, which says what is from before and for later too', () => {
    const tasks = [
      on('day before', '2026-10-12'),
      on('its day', '2026-10-13'),
      on('day after', '2026-10-14'),
      fixed('over', '2026-10-12T18:00', '2026-10-13T00:00'),
      fixed('now', '2026-10-12T18:00', '2026-10-13T07:00'),
      fixed('ahead', '2026-10-14T00:00', '2026-10-14T07:00'),
      until('any day', '2026-10-19T00:00'),
      until('own day', '2026-10-16T00:00', '2026-10-13'),
      until('other day', '2026-10-16T00:00', '2026-10-14'),
      until('lapsed', '2026-10-13T00:00', '2026-10-12'),
      {
        ...until('not yet', '2026-10-18T00:00', '2026-10-16'),
        window: { start: at('2026-10-15T00:00'), end: at('2026-10-18T00:00') },
      },
    ];
    const places = tasks.map((task) => {
      const place = placeOn(task, day, timeZone);
      return [task.id, place.in === 'can wait' ? `by ${place.by.toString()}` : place.in];
    });
    expect(Object.fromEntries(places)).toEqual({
      ...{ 'day before': 'earlier', 'its day': 'today', 'day after': 'later' },
      ...{ over: 'earlier', now: 'today', ahead: 'later' },
      ...{ 'any day': 'by 2026-10-18', 'own day': 'today', 'other day': 'by 2026-10-15' },
      ...{ lapsed: 'earlier', 'not yet': 'later' },
    });
    // That day's, then what is left of earlier ones, then what can wait, by its last day.
    const inOrder = tasks.toSorted((a, b) =>
      byPlace(placeOn(a, day, timeZone), placeOn(b, day, timeZone)),
    );
    expect(inOrder.map(({ id }) => id)).toEqual([
      ...['its day', 'now', 'own day', 'day before', 'over', 'lapsed'],
      ...['other day', 'any day', 'day after', 'ahead', 'not yet'],
    ]);
    const is = (place: string) => places.filter(([, one]) => one?.startsWith(place));
    expect(counted(tasks)).toEqual(is('today').map(([id]) => id));
    expect(later(tasks)).toMatchObject({ count: is('by').length, by: '2026-10-15' });
  });
});
