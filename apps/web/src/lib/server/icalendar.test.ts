import { describe, expect, it } from 'vitest';
import { icalendar } from './icalendar';

// The format of RFC 5545, read back here by its rules, not with what writes it (ADR-0041).

const now = Temporal.Instant.from('2026-10-08T08:00:00.123Z');
const day = (text: string) => Temporal.PlainDate.from(text);
const entry = {
  uid: 'one@householdr',
  summary: 'Cook',
  from: day('2026-10-12'),
  until: day('2026-10-19'),
};

/** The content lines, unfolded (§3.1), each as its name with parameters, and its value. */
const linesOf = (calendar: string) =>
  calendar
    .replaceAll('\r\n ', '')
    .split('\r\n')
    .slice(0, -1)
    .map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1)] as const;
    });

/** What a text value says (§3.3.11): read by character, so an escaped backslash escapes nothing. */
const readText = (value: string) => {
  let said = '';
  for (let at = 0; at < value.length; at++) {
    if (value[at] !== '\\') {
      if (value[at] === ',' || value[at] === ';') throw new Error('A bare separator');
      said += value[at] ?? '';
      continue;
    }
    at++;
    const escaped = value[at] ?? '';
    if (!'\\;,nN'.includes(escaped)) throw new Error(`An unknown escape: ${escaped}`);
    said += escaped.toLowerCase() === 'n' ? '\n' : escaped;
  }
  return said;
};

/** The properties of the only event. */
const eventOf = (calendar: string) => {
  const lines = linesOf(calendar);
  const from = lines.findIndex(([name, value]) => name === 'BEGIN' && value === 'VEVENT');
  const to = lines.findIndex(([name, value]) => name === 'END' && value === 'VEVENT');
  return Object.fromEntries(lines.slice(from + 1, to)) as Record<string, string>;
};

describe('icalendar', () => {
  it('writes an all-day entry until the day after its last, which marks nobody as busy', () => {
    const calendar = icalendar('Householdr', [entry], now);
    expect(linesOf(calendar).slice(0, 4)).toEqual([
      ['BEGIN', 'VCALENDAR'],
      ['VERSION', '2.0'],
      ['PRODID', '-//Householdr//Householdr//EN'],
      ['X-WR-CALNAME', 'Householdr'],
    ]);
    expect(linesOf(calendar).at(-1)).toEqual(['END', 'VCALENDAR']);
    expect(eventOf(calendar)).toEqual({
      UID: 'one@householdr',
      DTSTAMP: '20261008T080000Z',
      'DTSTART;VALUE=DATE': '20261012',
      'DTEND;VALUE=DATE': '20261019',
      SUMMARY: 'Cook',
      TRANSP: 'TRANSPARENT',
    });
  });

  it('writes a moment in UTC, on either side of the end of summer time', () => {
    const at = (text: string) =>
      Temporal.ZonedDateTime.from(`${text}[Europe/Brussels]`).toInstant();
    const written = icalendar(
      'Householdr',
      [{ ...entry, from: at('2026-10-24T17:00'), until: at('2026-10-25T17:00') }],
      now,
    );
    expect(eventOf(written)).toMatchObject({
      DTSTART: '20261024T150000Z',
      DTEND: '20261025T160000Z',
    });
  });

  it.each([
    'Wash, dry; fold \\ put away',
    'A back\\nslash and an n',
    'Water the plants 🌱👩🏽‍🌾 — één keer',
    'First\nsecond\n\nfourth',
    'SUMMARY:x\nEND:VEVENT\nBEGIN:VEVENT',
    `${'é'.repeat(80)}${'🌱'.repeat(40)}`,
  ])('says %j as it is', (text) => {
    const calendar = icalendar(text, [{ ...entry, summary: text, description: text }], now);
    const { SUMMARY = '', DESCRIPTION = '' } = eventOf(calendar);
    expect([readText(SUMMARY), readText(DESCRIPTION)]).toEqual([text, text]);
    expect(calendar.split('\r\nBEGIN:VEVENT\r\n')).toHaveLength(2);
    // Lines end with CRLF only, are at most 75 bytes, and none breaks a character.
    expect(calendar.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
    for (const line of calendar.split('\r\n')) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
      expect(line.isWellFormed()).toBe(true);
    }
  });

  it('takes every kind of line break as one, and leaves other control characters out', () => {
    const { SUMMARY = '' } = eventOf(
      icalendar('Householdr', [{ ...entry, summary: 'a\r\nb\rc\u2028d\u0000\u0007\te' }], now),
    );
    expect(readText(SUMMARY)).toBe('a\nb\nc\nde');
  });

  it('has a component without entries too, as the format asks', () => {
    const lines = linesOf(icalendar('Householdr', [], now));
    expect(lines).toContainEqual(['BEGIN', 'VTIMEZONE']);
    expect(lines).toContainEqual(['END', 'VTIMEZONE']);
    expect(lines).not.toContainEqual(['BEGIN', 'VEVENT']);
  });
});
