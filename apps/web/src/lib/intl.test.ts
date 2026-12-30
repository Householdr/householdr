import { describe, expect, it } from 'vitest';
import {
  calendarDay,
  calendarDays,
  clockTime,
  dayAndTime,
  dayText,
  dayTime,
  onSameDay,
  factorText,
  formattingLocale,
  fullDay,
  timeText,
  timeZoneName,
  weekdayOn,
  momentsBetween,
  nearDays,
  weekDay,
} from './intl';

// 8 October 2026, 10:00 in Brussels.
const at = Date.UTC(2026, 9, 8, 8);

describe('the locale values are written in (ADR-0008 §6)', () => {
  it('is the page’s language with the country of the account’s culture', () => {
    expect(formattingLocale('en', 'nl-BE')).toBe('en-BE');
    expect(formattingLocale('nl', 'nl-BE')).toBe('nl-BE');
    expect(formattingLocale('nl', 'en-NL')).toBe('nl-NL');
  });

  it('keeps the country of a culture whose language isn’t offered (ADR-0016 §1)', () => {
    expect(formattingLocale('en', 'de-BE')).toBe('en-BE');
  });

  it('is the page’s language alone for someone not signed in', () => {
    expect(formattingLocale('en', null)).toBe('en');
    expect(formattingLocale('nl', null)).toBe('nl');
  });

  it('writes a day with the culture’s conventions, in the page’s language', () => {
    expect(dayText('2026-10-08', formattingLocale('en', 'nl-BE'))).toBe('8 October 2026');
    expect(dayText('2026-10-08', formattingLocale('en', 'en-US'))).toBe('October 8, 2026');
    expect(dayText('2026-10-08', formattingLocale('nl', 'nl-BE'))).toBe('8 oktober 2026');
  });

  it('writes a factor with the culture’s decimal mark, such as how hard a task is (ADR-0003 §3c)', () => {
    expect(factorText(1.5, 'en-GB')).toBe('1.5');
    expect(factorText(1.5, 'nl-BE')).toBe('1,5');
    expect(factorText(2, 'nl-BE')).toBe('2');
  });

  it('writes an amount of time in hours and minutes, without what is zero (ADR-0052 §1)', () => {
    expect(timeText(135, 'en-BE')).toBe('2 hours 15 minutes');
    expect(timeText(135, 'nl-BE')).toBe('2 uur 15 minuten');
    expect(timeText(61, 'en-BE')).toBe('1 hour 1 minute');
    expect(timeText(120, 'en-BE')).toBe('2 hours');
    expect(timeText(45, 'en-BE')).toBe('45 minutes');
    expect(timeText(0, 'en-BE')).toBe('0 minutes');
  });

  it('writes a time of day with the culture’s clock, such as quiet hours (ADR-0014 §4)', () => {
    expect(clockTime('21:30', 'en-BE')).toBe('21:30');
    expect(clockTime('07:05', 'nl-BE')).toBe('07:05');
    expect(clockTime('21:30', 'en-US')).toBe('9:30 PM');
  });

  it('writes a day in full, as a vague day’s tooltip does (ADR-0008 §6, clarification)', () => {
    expect(fullDay('2026-10-08', 'en-BE')).toBe('Thursday, 8 October 2026');
    expect(fullDay('2026-10-08', 'nl-BE')).toBe('donderdag 8 oktober 2026');
  });

  it('calls the first of a month “1er” in French, wherever it is written', () => {
    const first = Date.UTC(2027, 0, 1, 12);
    expect(dayText('2027-01-01', 'fr-BE')).toBe('1er janvier 2027');
    expect(fullDay('2027-01-01', 'fr-BE')).toBe('vendredi 1er janvier 2027');
    expect(calendarDay('2027-01-01', 'fr-BE')).toBe('vendredi 1er janvier 2027');
    expect(weekDay('2027-01-01', 'fr-BE')).toBe('vendredi 1er janvier');
    expect(dayAndTime(first, 'UTC', 'fr-BE')).toContain('vendredi 1er janvier 2027');
    expect(momentsBetween(first, first + 86_400_000, 'UTC', 'fr-BE')).toContain('1er janvier');
    expect(calendarDays('2027-02-01', '2027-02-07', 'fr-BE')).toContain('1er');
    expect(nearDays({ first: '2027-01-01' }, 'fr-BE', first)).toBe('1er janvier');
    expect(nearDays({ first: '2026-12-28', last: '2027-01-01' }, 'fr-BE', first)).toBe(
      '28 décembre – 1er janvier',
    );
  });

  it('names the weekday of a day, whatever the time zone it is read in', () => {
    expect(weekdayOn('2026-10-05', 'en-BE')).toBe('Monday');
    expect(weekdayOn('2026-10-11', 'en-BE')).toBe('Sunday');
    expect(weekdayOn('2026-10-11', 'nl-BE')).toBe('zondag');
  });

  it('writes a set time as its weekday and time of day, as a fixed task’s window (ADR-0004 §4)', () => {
    expect(dayTime(at, 'Europe/Brussels', 'en-BE')).toBe('Thursday 10:00');
    expect(dayTime(at, 'Europe/Brussels', 'nl-BE')).toBe('donderdag 10:00');
  });
});

describe('whether two times are on one day', () => {
  it('goes by the day in the time zone, not in UTC', () => {
    const evening = Date.UTC(2026, 0, 6, 22, 30);
    const night = Date.UTC(2026, 0, 6, 23, 30);
    expect(onSameDay(evening, night, 'UTC')).toBe(true);
    // Half past eleven, and half past midnight.
    expect(onSameDay(evening, night, 'Europe/Brussels')).toBe(false);
  });
});

describe('the name of a time zone', () => {
  it('is its city and its name in the locale', () => {
    expect(timeZoneName('Europe/Brussels', 'en-BE', at)).toBe('Brussels (Central European Time)');
    expect(timeZoneName('Atlantic/Canary', 'en', at)).toBe('Canary (Western European Time)');
    expect(timeZoneName('Indian/Reunion', 'en', at)).toBe('Reunion (Réunion Time)');
  });

  it('writes the city with spaces for underscores, as the IANA name has it in every language', () => {
    expect(timeZoneName('America/Argentina/Buenos_Aires', 'en', at)).toBe(
      'Buenos Aires (Argentina Standard Time)',
    );
    expect(timeZoneName('America/Argentina/Buenos_Aires', 'nl', at)).toBe(
      'Buenos Aires (Argentijnse standaardtijd)',
    );
    expect(timeZoneName('Europe/Brussels', 'nl-BE', at)).toBe('Brussels (Midden-Europese tijd)');
  });

  it('has the offset where Intl has no name for the zone', () => {
    expect(timeZoneName('Etc/GMT-3', 'en', at)).toBe('GMT-3 (GMT+03:00)');
    expect(timeZoneName('Etc/GMT-3', 'nl', at)).toBe('GMT-3 (GMT+03:00)');
  });

  it('is the zone’s name at the time, as its rules have changed over the years', () => {
    expect(timeZoneName('Europe/Kyiv', 'en', at)).toBe('Kyiv (Eastern European Time)');
    expect(timeZoneName('Europe/Kyiv', 'en', Date.UTC(1980, 0, 15))).toBe(
      'Kyiv (Moscow Standard Time)',
    );
  });
});

describe('a day or days near today (ADR-0049 §9)', () => {
  const now = Date.UTC(2026, 11, 29, 12);

  it.each([
    [{ first: '2027-01-05' }, '5 January'],
    [{ first: '2026-12-28', last: '2027-01-03' }, '28 December – 3 January'],
    [{ first: '2026-06-30' }, '30 June'],
    [{ first: '2027-06-28' }, '28 June'],
    [{ first: '2027-06-29' }, '29 June 2027'],
    [{ first: '2026-06-29' }, '29 June 2026'],
  ])('%j is %s', (days, text) => {
    // Browsers write a range with thin spaces.
    expect(nearDays(days, 'en-BE', now).replace(/\s/g, ' ')).toBe(text);
  });
});
