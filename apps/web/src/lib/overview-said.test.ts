import { describe, expect, it } from 'vitest';
import { overviewSaid } from './overview-said';

describe('overviewSaid (ADR-0046)', () => {
  const one = { count: 1, by: '2026-10-18', all: true, said: 'weekday' as const };
  const more = { ...one, count: 3 };
  type Later = Parameters<typeof overviewSaid>[0]['later'];
  const said = (count: number, later: Later, isToday = true) =>
    overviewSaid({ count, later }, { locale: 'en-BE', isToday });

  it('says what its day has, and what can wait and by when', () => {
    expect(said(2, null)).toBe('Your daily overview: 2 tasks.');
    expect(said(2, more)).toBe('Your daily overview: 2 for today, 3 to do by Sunday.');
    expect(said(0, one)).toBe('Your daily overview: 1 task to do by Sunday.');
    expect(said(0, more)).toBe('Your daily overview: 3 tasks to do by Sunday.');
  });

  it('says the first of several last days', () => {
    const differing = { ...more, all: false };
    expect(said(0, differing)).toBe('Your daily overview: 3 tasks to do, the first by Sunday.');
    expect(said(2, differing)).toBe(
      'Your daily overview: 2 for today, 3 more to do, the first by Sunday.',
    );
  });

  it('says today on the last day, and that day when it is read later', () => {
    const last = { ...more, said: 'today' as const };
    expect(said(0, last)).toBe('Your daily overview: 3 tasks to do by the end of today.');
    expect(said(0, last, false)).toBe('Your daily overview: 3 tasks to do by the end of that day.');
    expect(said(2, last)).toBe('Your daily overview: 2 for today, 3 to do by the end of the day.');
    expect(said(2, last, false)).toBe(
      'Your daily overview: 2 for that day, 3 to do by the end of the day.',
    );
  });

  it('says the date too when that day is a week away or more', () => {
    expect(said(0, { ...more, said: 'date' })).toMatch(/ to do by Sunday,? 18 October\.$/);
  });
});
