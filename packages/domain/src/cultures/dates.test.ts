import { describe, expect, it } from 'vitest';
import { dateText } from './dates';

const long = (locale: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'long' }) =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
const day = (year: number, month: number, date: number) => Date.UTC(year, month - 1, date);

describe('dateText (ADR-0008 §6, ADR-0016)', () => {
  it('calls the first of a month “1er” in French, whatever the country', () => {
    for (const locale of ['fr', 'fr-BE', 'fr-FR', 'fr-CA']) {
      expect(dateText(long(locale), day(2027, 1, 1))).toBe('1er janvier 2027');
    }
    expect(dateText(long('fr-BE', { dateStyle: 'full' }), day(2027, 1, 1))).toBe(
      'vendredi 1er janvier 2027',
    );
  });

  it('does so at either end of a range', () => {
    const format = long('fr-BE');
    expect(dateText(format, day(2027, 2, 1), day(2027, 2, 7))).toMatch(
      /^1er\s?–\s?7 février 2027$/,
    );
    expect(dateText(format, day(2026, 12, 28), day(2027, 1, 1))).toMatch(/\s–\s1er janvier 2027$/);
  });

  it('leaves every other number alone', () => {
    const time = { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' } as const;
    expect(dateText(long('fr', time), day(2027, 1, 11) + 60 * 60_000)).toMatch(
      /^11 janvier (à|,) 0?1[: h]+00$/,
    );
    expect(dateText(long('fr', { dateStyle: 'short' }), day(2027, 1, 1))).toBe('01/01/2027');
    const numeric = { day: 'numeric', month: 'numeric' } as const;
    expect(dateText(long('fr', numeric), day(2027, 1, 1))).not.toContain('er');
  });

  it('writes other languages as their own format does', () => {
    expect(dateText(long('en-BE'), day(2027, 1, 1))).toBe('1 January 2027');
    expect(dateText(long('nl-BE'), day(2027, 1, 1))).toBe('1 januari 2027');
    const format = long('nl-BE');
    expect(dateText(format, day(2027, 1, 1), day(2027, 1, 7))).toBe(
      format.formatRange(day(2027, 1, 1), day(2027, 1, 7)),
    );
  });
});
