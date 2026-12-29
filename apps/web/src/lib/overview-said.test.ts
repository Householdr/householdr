import { describe, expect, it } from 'vitest';
import { overviewSaid } from './overview-said';

describe('overviewSaid (ADR-0046)', () => {
  const one = { count: 1, by: '2026-10-18', all: true, near: true };
  const more = { ...one, count: 3 };
  const said = (count: number, later: typeof one | null) => overviewSaid({ count, later }, 'en-BE');

  it('says what its day has, and what can wait and by when', () => {
    expect(said(2, null)).toBe('Your daily overview: 2 tasks.');
    expect(said(2, more)).toBe('Your daily overview: 2 for that day, 3 to do by Sunday.');
    expect(said(0, one)).toBe('Your daily overview: 1 task to do by Sunday.');
    expect(said(0, more)).toBe('Your daily overview: 3 tasks to do by Sunday.');
  });

  it('says the first of several last days', () => {
    const differing = { ...more, all: false };
    expect(said(0, differing)).toBe('Your daily overview: 3 tasks to do, the first by Sunday.');
    expect(said(2, differing)).toBe(
      'Your daily overview: 2 for that day, 3 more to do, the first by Sunday.',
    );
  });

  it('says the date too when that day is a week away or more', () => {
    expect(said(0, { ...more, near: false })).toMatch(/ to do by Sunday,? 18 October\.$/);
  });
});
