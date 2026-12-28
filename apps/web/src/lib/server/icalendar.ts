// Writes a calendar as RFC 5545 has it: no more of the format than our entries need (ADR-0041).

interface Entry {
  /** Unique in the world and the same each time, so an app never shows an entry twice (§3.8.4.7). */
  uid: string;
  summary: string;
  description?: string;
  /** Two moments, or two days, of which the last isn't part of it any more (§3.6.1). */
  from: Temporal.Instant | Temporal.PlainDate;
  until: Temporal.Instant | Temporal.PlainDate;
}

/** A text value: backslashes, semicolons, commas and line breaks escaped, no other controls (§3.3.11). */
const text = (value: string) =>
  value
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\r\n|[\r\n\u2028\u2029]/g, '\\n')
    .replace(/\p{Cc}/gu, '');

/** A moment in UTC, so no time zone has to be described (§3.3.5). */
const moment = (at: Temporal.Instant) =>
  at.toString({ smallestUnit: 'second' }).replace(/[-:]/g, '');

const dateProperty = (name: string, value: Temporal.Instant | Temporal.PlainDate) =>
  value instanceof Temporal.PlainDate
    ? `${name};VALUE=DATE:${value.toString().replaceAll('-', '')}`
    : `${name}:${moment(value)}`;

/** Splits a line into ones of at most 75 bytes, never within a character (§3.1). */
function fold(line: string): string {
  const lines = [''];
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      lines.push(' ');
      bytes = 1;
    }
    lines[lines.length - 1] += character;
    bytes += size;
  }
  return lines.join('\r\n');
}

// A calendar has at least one component (§3.4): one without entries describes a time zone.
const noEntries = [
  'BEGIN:VTIMEZONE',
  'TZID:UTC',
  'BEGIN:STANDARD',
  'DTSTART:19700101T000000',
  'TZOFFSETFROM:+0000',
  'TZOFFSETTO:+0000',
  'END:STANDARD',
  'END:VTIMEZONE',
];

/** The calendar called `name` with `entries`, written at `now`. */
export function icalendar(name: string, entries: readonly Entry[], now: Temporal.Instant): string {
  const events = entries.flatMap(({ uid, summary, description, from, until }) => [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${moment(now)}`,
    dateProperty('DTSTART', from),
    dateProperty('DTEND', until),
    `SUMMARY:${text(summary)}`,
    ...(description === undefined ? [] : [`DESCRIPTION:${text(description)}`]),
    // Doesn't mark its holder as busy (ADR-0041 §1).
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
  ]);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Householdr//Householdr//EN',
    // Outside the standard, but what Google, Apple and Outlook call the calendar by.
    `X-WR-CALNAME:${text(name)}`,
    ...(events.length > 0 ? events : noEntries),
    'END:VCALENDAR',
  ];
  return lines.map((line) => `${fold(line)}\r\n`).join('');
}
