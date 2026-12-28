import { describe, expect, it } from 'vitest';
import { calendarFile, readCalendarFile } from './calendar-file';

// Reading the dates of a calendar file (ADR-0042 §1, §2; TEST-1). Files in the shapes that waste
// collectors and calendar apps write, with invented data (TEST-8).

const today = Temporal.PlainDate.from('2026-12-28');
const timeZone = 'Europe/Brussels';

/** An entry with `lines`. */
const entry = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const on = (day: string, title = 'PMD') =>
  entry(`DTSTART;VALUE=DATE:${day}`, `SUMMARY:${title}`, `UID:${day}-${title}@example.org`);

/** A calendar file with the lines of `parts`. */
const file = (parts: string[][], end = '\r\n') =>
  ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts.flat(), 'END:VCALENDAR', ''].join(end);

/** What is read of a file, its dates as text, or the error. */
const read = (text: string, zone = timeZone) => {
  const result = readCalendarFile(text, { timeZone: zone, today });
  if (!result.ok) return result.error;
  const { titles, repeating, unreadable } = result;
  return {
    titles: titles.map(({ title, dates }) => [title, ...dates.map(String)]),
    repeating,
    unreadable,
  };
};

/** The one title and its dates of a file with only `lines` as an entry. */
const only = (...lines: string[]) => {
  const result = read(file([entry(...lines)]));
  return typeof result === 'string' ? result : (result.titles[0] ?? result);
};

/** The day read of an entry that starts at `start`, a `DTSTART` with its parameters. */
const dayOf = (start: string) => only(start, 'SUMMARY:PMD')[1 as never];

describe('readCalendarFile (ADR-0042 §1, §2)', () => {
  it('gives each title its dates, in order and once', () => {
    const days = [on('20270119'), on('20270105'), on('20270106', 'Papier'), on('20270105')];
    expect(read(file(days))).toEqual({
      titles: [
        ['PMD', '2027-01-05', '2027-01-19'],
        ['Papier', '2027-01-06'],
      ],
      repeating: 0,
      unreadable: 0,
    });
  });

  it('takes the days from today up to two years on', () => {
    const days = ['20261227', '20261228', '20281228', '20281229'].map((day) => on(day));
    expect(read(file(days))).toMatchObject({ titles: [['PMD', '2026-12-28', '2028-12-28']] });
    expect(read(file([on('20260105')]))).toEqual({ titles: [], repeating: 0, unreadable: 0 });
  });

  it('reads any line ends, empty lines, folded lines and names in any case', () => {
    const expected = { titles: [['PMD en papier', '2027-01-05']] };
    for (const end of ['\r\n', '\n', '\r', '\r\r\n', '\n\n']) {
      const folded = entry('dtstart;value=date:2027', '\t0105', 'Summary:PMD en', '  papier');
      expect(read(file([folded], end))).toMatchObject(expected);
    }
  });

  it('counts an entry with a time for its day in the household’s time zone', () => {
    // Midnight in Brussels, as some write a whole day.
    expect(dayOf('DTSTART:20270104T230000Z')).toBe('2027-01-05');
    expect(dayOf('DTSTART;TZID=America/New_York:20270104T200000')).toBe('2027-01-05');
    expect(dayOf('DTSTART;TZID="Europe/Brussels":20270105T000000')).toBe('2027-01-05');
    // Without a time zone, or in one of the file's own, it is the day as it is written.
    expect(dayOf('DTSTART:20270105T233000')).toBe('2027-01-05');
    expect(dayOf('DTSTART;TZID=W. Europe Standard Time:20270105T233000')).toBe('2027-01-05');
    expect(dayOf('DTSTART;TZID=Nowhere/Town:20270105T233000')).toBe('2027-01-05');
  });

  it('counts an entry of several days for its first', () => {
    const lines = ['DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270109', 'SUMMARY:PMD'];
    expect(only(...lines)).toEqual(['PMD', '2027-01-05']);
  });

  it('leaves out entries that repeat, and says how many', () => {
    const repeating = [
      entry('DTSTART;VALUE=DATE:20270105', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Rest'),
      entry('DTSTART;VALUE=DATE:20270105', 'RDATE;VALUE=DATE:20270112', 'SUMMARY:Rest'),
      entry('DTSTART;VALUE=DATE:20270113', 'RECURRENCE-ID;VALUE=DATE:20270112', 'SUMMARY:Rest'),
    ];
    expect(read(file([...repeating, on('20270105')]))).toEqual({
      titles: [['PMD', '2027-01-05']],
      repeating: 3,
      unreadable: 0,
    });
  });

  it('leaves out cancelled entries, and says how many have no date it can read', () => {
    const cancelled = entry('DTSTART;VALUE=DATE:20270105', 'STATUS:Cancelled', 'SUMMARY:PMD');
    const days = ['20270230', '20271301', 'soon', '', '20270105T250000', '2027-01-05'];
    const broken = days.map((day) => entry(`DTSTART:${day}`, 'SUMMARY:PMD'));
    const undated = entry('SUMMARY:PMD');
    expect(read(file([cancelled, ...broken, undated]))).toEqual({
      titles: [],
      repeating: 0,
      unreadable: 7,
    });
  });

  it('reads only the entries themselves, not a time zone or an alarm', () => {
    const zone = [
      ...['BEGIN:VTIMEZONE', 'TZID:Europe/Brussels', 'BEGIN:STANDARD', 'DTSTART:19701025T030000'],
      ...['RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'],
    ];
    const alarm = ['BEGIN:VALARM', 'SUMMARY:Alarm', 'TRIGGER:-PT12H', 'END:VALARM'];
    const bin = entry(...alarm, 'DTSTART;VALUE=DATE:20270105', 'SUMMARY:PMD');
    expect(read(file([zone, bin]))).toEqual({
      titles: [['PMD', '2027-01-05']],
      repeating: 0,
      unreadable: 0,
    });
  });

  it('gives a title as plain text on one line, cut to its limit', () => {
    const title = (summary: string) => only('DTSTART:20270105', summary)[0 as never];
    expect(title('SUMMARY;LANGUAGE="nl:BE":🥬 Groente\\, fruit\\; tuin\\nafval')).toBe(
      '🥬 Groente, fruit; tuin afval',
    );
    expect(title('SUMMARY:  \u202ePMD\u061c\u0007 \u00a0 bak ')).toBe('PMD bak');
    expect(title('SUMMARY:<b>PMD</b>')).toBe('<b>PMD</b>');
    expect(title('CATEGORIES:PMD')).toBe('');
    expect(title(`SUMMARY:${'x'.repeat(100)}`)).toBe('x'.repeat(100));
    expect(title(`SUMMARY:${'x'.repeat(101)}`)).toBe(`${'x'.repeat(99)}…`);
    // Never within a character: this one is 7 long as a string counts.
    expect(title(`SUMMARY:${'👩🏽‍🍳'.repeat(100)}`)).toBe(`${'👩🏽‍🍳'.repeat(14)}…`);
  });

  it('keeps titles apart that are the same only once they are cut', () => {
    const long = 'x'.repeat(calendarFile.title);
    const days = [on('20270105', `${long} PMD`), on('20270106', `${long} Papier`)];
    const shown = `${'x'.repeat(calendarFile.title - 1)}…`;
    expect(read(file(days))).toMatchObject({
      titles: [
        [shown, '2027-01-05'],
        [shown, '2027-01-06'],
      ],
    });
  });

  it('refuses more entries than the limit', () => {
    const days = (count: number) => Array.from({ length: count }, () => on('20270105'));
    expect(read(file(days(calendarFile.entries)))).toMatchObject({
      titles: [['PMD', '2027-01-05']],
    });
    expect(read(file(days(calendarFile.entries + 1)))).toBe('too-large');
  });

  it('refuses what isn’t a whole calendar file', () => {
    const whole = file([on('20270105')]);
    const broken = [
      '',
      'PMD on 5 January',
      '<html><body>Not found</body></html>',
      // Broken off, so dates may be missing.
      whole.slice(0, whole.indexOf('END:VCALENDAR')),
      whole.slice(0, whole.indexOf('SUMMARY')),
      whole.replace('END:VEVENT\r\n', ''),
      // An entry outside a calendar.
      on('20270105').join('\r\n'),
      `${whole}END:VCALENDAR`,
    ];
    for (const text of broken) expect(read(text)).toBe('unreadable');
  });
});
