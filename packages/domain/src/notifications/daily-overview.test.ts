import { describe, expect, it } from 'vitest';
import { isOverviewTime, overviewOf, type OverviewTask } from './daily-overview';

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

describe('overviewOf (ADR-0014 §2, clarification)', () => {
  const on = (id: string, date: string): OverviewTask => ({
    id,
    date: Temporal.PlainDate.from(date),
    setTimes: null,
  });
  const fixed = (id: string, start: string, end: string): OverviewTask => ({
    id,
    date: Temporal.PlainDate.from('2026-10-01'),
    setTimes: { start: at(start), end: at(end) },
  });
  const counted = (tasks: OverviewTask[], away: { first: string; last: string }[] = []) =>
    overviewOf(tasks, day, {
      timeZone,
      away: away.map(({ first, last }) => ({
        from: Temporal.PlainDate.from(first),
        to: Temporal.PlainDate.from(last),
      })),
    }).map(({ id }) => id);

  it('counts one without set times on its own day only', () => {
    expect(
      counted([on('before', '2026-10-12'), on('today', '2026-10-13'), on('after', '2026-10-14')]),
    ).toEqual(['today']);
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

  it('counts nothing on a day the household is away', () => {
    const tasks = [on('today', '2026-10-13')];
    expect(counted(tasks, [{ first: '2026-10-13', last: '2026-10-13' }])).toEqual([]);
    expect(counted(tasks, [{ first: '2026-10-14', last: '2026-10-20' }])).toEqual(['today']);
  });
});
