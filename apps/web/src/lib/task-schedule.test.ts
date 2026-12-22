import type { Repeat } from '@householdr/application';
import { describe, expect, it } from 'vitest';
import { calendarValues, newRule, scheduleSoFar, scheduleValues } from './task-schedule';

// The advanced editor's fields, from and to the schedule they show (ADR-0004 §3).

describe('the advanced editor’s fields (ADR-0004 §3)', () => {
  it('show a schedule’s rules and dates, or one new rule from today', () => {
    expect(scheduleValues(undefined, '2026-10-08')).toEqual({
      rules: [newRule('2026-10-08')],
      extraDates: [],
      exceptionDates: [],
    });
    expect(
      scheduleValues(
        {
          rules: [
            { kind: 'weekdays-of-month', every: 2, which: [2, -1], day: 3, start: '2026-10-08' },
            { kind: 'year', start: '2027-03-03' },
          ],
          extraDates: ['2026-12-24'],
          exceptionDates: [],
        },
        '2026-10-08',
      ),
    ).toEqual({
      rules: [
        {
          ...newRule('2026-10-08'),
          kind: 'weekdays-of-month',
          every: '2',
          which: ['2', '-1'],
          day: '3',
        },
        { ...newRule('2027-03-03'), kind: 'year' },
      ],
      extraDates: ['2026-12-24'],
      exceptionDates: [],
    });
  });

  it('show a simple frequency as a rule for a task on an outside calendar (ADR-0007 §2)', () => {
    const start = '2026-10-15';
    const rules = (frequency: Repeat) => calendarValues({ frequency, start }).rules;
    // Its weekdays, and which weeks or day a rarer one falls on, are the calendar's to say.
    expect(rules('weekly')).toEqual([newRule(start)]);
    expect(rules('biweekly')).toEqual([{ ...newRule(''), every: '2' }]);
    expect(rules('monthly')).toEqual([{ ...newRule(''), kind: 'months' }]);
    expect(rules('tri-monthly')).toEqual([{ ...newRule(''), kind: 'months', every: '3' }]);
    expect(rules('yearly')).toEqual([{ ...newRule(''), kind: 'year' }]);
    // Once its days are set, those.
    const schedule = { rules: [], extraDates: ['2026-12-24'], exceptionDates: [] };
    expect(calendarValues({ frequency: 'advanced', start, schedule })).toEqual(schedule);
  });

  it('give the complete rules and filled-in dates so far, for the words', () => {
    const weekly = { ...newRule('2026-10-08'), days: ['3', '1'] };
    expect(
      scheduleSoFar({
        rules: [
          weekly,
          { ...weekly, days: [] },
          { ...weekly, every: '0' },
          { ...weekly, start: '' },
          { ...newRule('2026-10-08'), kind: 'weekdays-of-month', which: [], day: '2' },
          { ...newRule('2026-10-31'), kind: 'months', every: '2' },
        ],
        extraDates: ['', '2026-12-24'],
        exceptionDates: [''],
      }),
    ).toEqual({
      rules: [
        { kind: 'weeks', every: 1, days: [1, 3], start: '2026-10-08' },
        { kind: 'months', every: 2, start: '2026-10-31' },
      ],
      extraDates: ['2026-12-24'],
      exceptionDates: [],
    });
  });
});
