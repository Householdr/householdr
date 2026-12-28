import { describe, expect, it } from 'vitest';
import { runsOutAfter } from './run-out';

// When a household is told that a schedule of dates only runs out (ADR-0042 §3; TEST-1).

const day = (iso: string) => Temporal.PlainDate.from(iso);
const dates = { rules: [], extraDates: ['2026-12-29', '2026-12-15'].map(day), exceptionDates: [] };
const last = (schedule: Parameters<typeof runsOutAfter>[0], today: string) =>
  runsOutAfter(schedule, day(today))?.toString();

describe('runsOutAfter (ADR-0042 §3)', () => {
  it('gives the last date from four weeks before it, and once it has passed', () => {
    expect(last(dates, '2026-11-30')).toBeUndefined();
    for (const today of ['2026-12-01', '2026-12-29', '2026-12-30', '2027-06-01']) {
      expect(last(dates, today)).toBe('2026-12-29');
    }
  });

  it('never tells of a schedule with a rule', () => {
    const rules = [{ rrule: 'FREQ=YEARLY', start: day('2026-01-01') }];
    expect(last({ ...dates, rules }, '2027-06-01')).toBeUndefined();
  });

  it('looks past dates that are left out, unless they all are', () => {
    expect(last({ ...dates, exceptionDates: [day('2026-12-29')] }, '2026-11-17')).toBe(
      '2026-12-15',
    );
    const none = { ...dates, exceptionDates: dates.extraDates };
    expect(last(none, '2026-12-01')).toBe('2026-12-29');
  });
});
