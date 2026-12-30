import type { Repeat } from '@householdr/application';
import { advancedSchedule } from '@householdr/domain';
import { describe, expect, it } from 'vitest';
import {
  calendarValues,
  newRule,
  ruleField,
  scheduleFields,
  scheduleSoFar,
  scheduleValues,
  sentSchedule,
} from './task-schedule';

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
    const rules = (frequency: Repeat) => calendarValues({ frequency }).rules;
    // Its weekdays and its first date are the calendar's to say, a weekly one's too: made rarer,
    // the date picks the weeks.
    expect(rules('weekly')).toEqual([newRule('')]);
    expect(rules('biweekly')).toEqual([{ ...newRule(''), every: '2' }]);
    expect(rules('monthly')).toEqual([{ ...newRule(''), kind: 'months' }]);
    expect(rules('tri-monthly')).toEqual([{ ...newRule(''), kind: 'months', every: '3' }]);
    expect(rules('yearly')).toEqual([{ ...newRule(''), kind: 'year' }]);
    // Once its days are set, those.
    const schedule = { rules: [], extraDates: ['2026-12-24'], exceptionDates: [] };
    expect(calendarValues({ frequency: 'advanced', schedule })).toEqual(schedule);
  });

  it('show and give the part of the year a rule keeps to (ADR-0004 §2)', () => {
    const season = { from: '09-01', to: '06-30' };
    const weekly = { kind: 'weeks', every: 1, days: [2], start: '2026-10-08' } as const;
    const schedule = { rules: [{ ...weekly, season }], extraDates: [], exceptionDates: [] };
    const values = scheduleValues(schedule, '');
    expect(values.rules).toEqual([
      {
        ...newRule('2026-10-08'),
        days: ['2'],
        seasonal: 'on',
        seasonFromDay: '1',
        seasonFromMonth: '9',
        seasonToDay: '30',
        seasonToMonth: '6',
      },
    ]);
    expect(scheduleSoFar(values)).toEqual(schedule);
    expect(scheduleFields({ ...values, frequency: 'advanced' })).toEqual(schedule);
    const [rule = newRule('')] = values.rules;
    // Its days don't count unless it keeps to them, nor for every year's; one to fill in waits,
    // and one its month doesn't have is the month's last.
    const soFar = (fields: object) =>
      scheduleSoFar({ ...values, rules: [{ ...rule, ...fields }] }).rules;
    expect(soFar({ seasonal: '' })).toEqual([weekly]);
    expect(soFar({ kind: 'year' })).toEqual([{ kind: 'year', start: '2026-10-08' }]);
    expect(soFar({ seasonToDay: '31' })).toEqual(schedule.rules);
    expect(soFar({ seasonToDay: '' })).toEqual([]);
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

describe('the rules a form sends', () => {
  const formWith = (rules: number) => {
    const form = new FormData();
    for (let i = 0; i < rules; i++) form.set(ruleField(i, 'kind'), 'year');
    return form;
  };

  it('are read up to one more than a schedule may have, so that too many are still refused', () => {
    expect(sentSchedule(formWith(advancedSchedule.rules)).rules).toHaveLength(
      advancedSchedule.rules,
    );
    expect(sentSchedule(formWith(20)).rules).toHaveLength(advancedSchedule.rules + 1);
  });
});

describe('the dates a form sends', () => {
  const days = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      Temporal.PlainDate.from('2026-10-08').add({ days: i }).toString(),
    );
  const sent = (field: 'extraDates' | 'exceptionDates', dates: string[]) => {
    const form = new FormData();
    for (const date of dates) form.append(field, date);
    return sentSchedule(form)[field];
  };

  it.each(['extraDates', 'exceptionDates'] as const)(
    'are read up to one more than a schedule may have, so that too many are still refused: %s',
    (field) => {
      const most = advancedSchedule[field];
      expect(sent(field, days(most))).toEqual(days(most));
      expect(sent(field, days(most + 20))).toEqual(days(most + 1));
    },
  );

  it.each(['extraDates', 'exceptionDates'] as const)(
    'are all there when only rows left empty make them too many: %s',
    (field) => {
      const filled = days(advancedSchedule[field]);
      expect(sent(field, ['', ...filled, ''])).toEqual(filled);
      expect(sent(field, ['', '2026-10-08'])).toEqual(['', '2026-10-08']);
    },
  );
});
