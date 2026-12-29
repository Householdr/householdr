import { describe, expect, it } from 'vitest';
import { scheduleWords } from './schedule-words';
import { inLanguage } from './testing';
import type { ScheduleData } from './task-schedule';

// An advanced schedule read back in plain words, never as its rules (ADR-0004 §3, clarification).

const start = '2026-10-15';
const words = (schedule: Partial<ScheduleData>) =>
  scheduleWords({ rules: [], extraDates: [], exceptionDates: [], ...schedule }, 'en-GB');

describe('scheduleWords (ADR-0004 §3)', () => {
  it('says the waste calendar the ADR tests itself with', () => {
    expect(
      words({
        rules: [
          { kind: 'weekdays-of-month', every: 1, which: [4, 2], day: 2, start },
          { kind: 'weeks', every: 1, days: [3], start },
        ],
        exceptionDates: ['2026-11-11'],
      }),
    ).toBe('Every 2nd and 4th Tuesday of the month and every Wednesday; not on 11 November 2026');
  });

  it('says each kind of rule with its spacing', () => {
    expect(words({ rules: [{ kind: 'weeks', every: 2, days: [4, 1], start }] })).toBe(
      'Every 2 weeks on Monday and Thursday',
    );
    expect(words({ rules: [{ kind: 'months', every: 1, start: '2026-10-31' }] })).toBe(
      'Every month on day 31',
    );
    expect(words({ rules: [{ kind: 'months', every: 3, start }] })).toBe(
      'Every 3 months on day 15',
    );
    expect(
      words({ rules: [{ kind: 'weekdays-of-month', every: 2, which: [-1], day: 5, start }] }),
    ).toBe('Every 2 months on the last Friday');
    expect(words({ rules: [{ kind: 'year', start: '2027-03-03' }] })).toBe('Every year on 3 March');
  });

  it('says the first of the month in French as an ordinal, unlike the other days', async () => {
    const monthly = (every: number, start: string) => {
      const rules = [{ kind: 'months', every, start }] as const;
      const schedule = { rules: [...rules], extraDates: [], exceptionDates: [] };
      return inLanguage('fr', () => Promise.resolve(scheduleWords(schedule, 'fr-BE')));
    };
    expect(await monthly(1, '2026-10-01')).toBe('Chaque mois, le 1er');
    expect(await monthly(2, '2026-10-01')).toBe('Tous les 2 mois, le 1er');
    expect(await monthly(1, '2026-10-11')).toBe('Chaque mois, le 11');
    expect(await monthly(2, '2026-10-02')).toBe('Tous les 2 mois, le 2');
  });

  it('says the part of the year a rule keeps to (ADR-0004 §2)', () => {
    const tuesdays = { kind: 'weeks', every: 1, days: [2], start } as const;
    const pmd = { kind: 'weekdays-of-month', every: 1, which: [2, 4], day: 2, start } as const;
    expect(
      words({
        rules: [
          { ...pmd, season: { from: '09-01', to: '06-30' } },
          { ...tuesdays, season: { from: '07-01', to: '08-31' } },
        ],
      }),
    ).toBe(
      'Every 2nd and 4th Tuesday of the month from September to June and every Tuesday from July to August',
    );
    const season = (from: string, to: string) =>
      words({ rules: [{ ...tuesdays, season: { from, to } }] });
    expect(season('07-01', '07-31')).toBe('Every Tuesday in July');
    expect(season('06-15', '09-15')).toBe('Every Tuesday from 15 June to 15 September');
    expect(season('12-01', '02-29')).toBe('Every Tuesday from December to February');
    expect(season('12-01', '02-28')).toBe('Every Tuesday from 1 December to 28 February');
  });

  it('says how many extra dates there are, and the last, when there are more than ten (ADR-0042 §1)', () => {
    const rule = { kind: 'weeks', every: 1, days: [3], start } as const;
    const extraDates = Array.from({ length: 11 }, (_, i) => `2027-01-${String(21 - i)}`);
    expect(words({ extraDates })).toBe('On 11 dates, up to 21 January 2027');
    expect(words({ rules: [rule], extraDates })).toMatch(
      /; also on 11 dates, up to 21 January 2027$/,
    );
    expect(words({ extraDates: extraDates.slice(1) })).toMatch(/^On 11 January 2027, .* and 20 /);
  });

  it('adds extra dates in order, or gives them alone', () => {
    const rule = { kind: 'weeks', every: 1, days: [3], start } as const;
    expect(words({ rules: [rule], extraDates: ['2026-12-24', '2026-11-12'] })).toBe(
      'Every Wednesday; also on 12 November 2026 and 24 December 2026',
    );
    expect(words({ extraDates: ['2026-10-17'] })).toBe('On 17 October 2026');
  });
});
