import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scheduleDateRange } from './advanced';
import { calendarFile, readCalendarFile } from './calendar-file';

// A calendar file is written by a stranger, so whatever is in it, reading it ends, in time, with an
// error or with titles and dates within the limits (ADR-0042 §2; TEST-1).

const today = Temporal.PlainDate.from('2026-12-28');
const { earliest, latest } = scheduleDateRange(today);
const read = (text: string) => readCalendarFile(text, { timeZone: 'Europe/Brussels', today });

/** Pieces a file is made of, whole and broken, to put together in any order. */
const piece = fc.oneof(
  fc.constantFrom(
    ...['BEGIN:VCALENDAR', 'END:VCALENDAR', 'BEGIN:VEVENT', 'END:VEVENT', 'BEGIN:VALARM'],
    ...['END:VALARM', 'BEGIN:', 'END:', 'RRULE:FREQ=DAILY', 'STATUS:CANCELLED', ' ', '\t', ''],
    ...['DTSTART:20270105', 'DTSTART;TZID=:20270105T000000', 'DTSTART;TZID="Europe/Paris:20270105'],
    ...['DTSTART:20270105T000000Z', 'DTSTART:99999999T999999Z', 'DTSTART:00000101T000000Z'],
    ...['DTSTART;TZID=Etc/GMT+12:99991231T235959', 'SUMMARY:PMD', 'SUMMARY:\\', 'SUMMARY:\ud800'],
  ),
  fc.string({ unit: 'binary' }).map((value) => `SUMMARY:${value}`),
  fc.string().map((value) => `DTSTART:${value}`),
  fc.string(),
);
const lineEnd = fc.constantFrom('\r\n', '\n', '\r', '\r\n ', '\n\t', '');
const broken = fc.array(fc.tuple(piece, lineEnd)).map((lines) => lines.flat().join(''));

const event = fc
  .record({
    days: fc.integer({ min: -800, max: 800 }),
    title: fc.string({ unit: 'grapheme', maxLength: 300 }),
  })
  .map(({ days, title }) => ({
    day: today.add({ days }),
    title: title.replace(/[\r\n]/g, ''),
  }));

/** The lines of a calendar with `events`. */
const linesOf = (events: { day: Temporal.PlainDate; title: string }[]) => [
  'BEGIN:VCALENDAR',
  ...events.flatMap(({ day, title }) => [
    ...['BEGIN:VEVENT', `DTSTART;VALUE=DATE:${day.toString().replaceAll('-', '')}`],
    ...[`SUMMARY:${title}`, 'END:VEVENT'],
  ]),
  'END:VCALENDAR',
];

const withinLimits = (text: string) => {
  const result = read(text);
  if (!result.ok) return;
  for (const { title, dates } of result.titles) {
    expect(title.length).toBeLessThanOrEqual(calendarFile.title);
    expect(title).not.toMatch(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
    expect(title.isWellFormed()).toBe(true);
    expect(dates.length).toBeGreaterThan(0);
    expect(new Set(dates.map(String)).size).toBe(dates.length);
    expect(dates).toEqual(dates.toSorted((a, b) => Temporal.PlainDate.compare(a, b)));
    for (const date of dates) {
      expect(Temporal.PlainDate.compare(date, earliest)).toBeGreaterThanOrEqual(0);
      expect(Temporal.PlainDate.compare(date, latest)).toBeLessThanOrEqual(0);
    }
  }
};

describe('readCalendarFile invariants (ADR-0042 §2)', () => {
  it('reads anything within its limits, or refuses it', async () => {
    await fc.assert(fc.property(broken, withinLimits), { numRuns: 500 });
    const inEntry = broken.map(
      (text) => `BEGIN:VCALENDAR\nBEGIN:VEVENT\n${text}\nEND:VEVENT\nEND:VCALENDAR`,
    );
    await fc.assert(fc.property(inEntry, withinLimits), { numRuns: 500 });
  });

  it('gives every date in range of a file, however its lines are folded', async () => {
    await fc.assert(
      fc.property(
        fc.array(event, { maxLength: 30 }),
        fc.integer({ min: 1, max: 75 }),
        lineEnd.filter((end) => /^[\r\n]+$/.test(end)),
        (events, width, end) => {
          const fold = (line: string) =>
            Array.from({ length: Math.ceil(line.length / width) }, (_, i) =>
              line.slice(i * width, (i + 1) * width),
            ).join(`${end} `);
          const text = linesOf(events).map(fold).join(end);
          const result = read(text);
          const days = result.ok ? result.titles.flatMap(({ dates }) => dates.map(String)) : [];
          const expected = events
            .filter(({ day }) => Temporal.PlainDate.compare(day, earliest) >= 0)
            .filter(({ day }) => Temporal.PlainDate.compare(day, latest) <= 0);
          expect(new Set(days)).toEqual(new Set(expected.map(({ day }) => day.toString())));
        },
      ),
    );
  });

  it('refuses a file that broke off anywhere', async () => {
    const whole = linesOf([
      { day: today.add({ days: 8 }), title: 'PMD' },
      { day: today.add({ days: 9 }), title: 'Papier' },
    ]).join('\r\n');
    await fc.assert(
      fc.property(fc.integer({ min: 0, max: whole.length - 1 }), (length) => {
        expect(read(whole.slice(0, length))).toEqual({ ok: false, error: 'unreadable' });
      }),
    );
  });

  // Within the time a test gets: anything that isn't about as long as the file takes minutes.
  it('reads the largest file of any one thing in time', () => {
    const { bytes } = calendarFile;
    const filled = (part: string) => part.repeat(Math.floor(bytes / part.length));
    const start = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20270105\nSUMMARY:';
    const parts = ['\n', '\n ', ' ', '"', '\\', '\\n', ';', ':', 'x', 'BEGIN:A\n', '\u0301', '👩‍'];
    for (const part of parts) {
      withinLimits(`${start}${filled(part)}\nEND:VEVENT\nEND:VCALENDAR`);
      withinLimits(filled(part));
    }
  });
});
