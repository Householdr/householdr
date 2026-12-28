import { advancedSchedule, scheduleDateRange } from './advanced';

/** The limits of a calendar file (ADR-0042 §2). */
export const calendarFile = {
  bytes: 500_000,
  entries: 1000,
  /** Of a title, in characters as a string counts them: more is cut. */
  title: 100,
  /** Of the dates one task takes from it. */
  dates: advancedSchedule.extraDates,
} as const;

/** The dates of a calendar file that have the same whole title, in order, each once. */
export interface TitledDates {
  /** As plain text, cut to the limit; empty for entries without one. */
  title: string;
  dates: Temporal.PlainDate[];
}

export type CalendarFile =
  | {
      ok: true;
      /** The titles with a date in range, in the order the file has them. */
      titles: TitledDates[];
      /** How many entries were left out as they repeat: the editor can make that rule itself. */
      repeating: number;
      /** How many entries have no date that can be read. */
      unreadable: number;
    }
  /** It has more entries than the limit, or isn't a whole calendar file. */
  | { ok: false; error: 'too-large' | 'unreadable' };

const lineEnd = /\r\n|\r|\n/;

/** The most of a line that is read: titles are cut and dates are short, so the rest says nothing. */
const longestLine = 2000;

/**
 * The lines of `text`, each put together again from the parts it was folded into (RFC 5545 §3.1),
 * whatever its line ends, and cut to `longestLine`. Empty ones, which the format doesn't have, are
 * left out, also within a folded line.
 */
function* unfolded(text: string): Generator<string> {
  let line = '';
  for (const part of text.split(lineEnd)) {
    if (part === '') continue;
    if (part.startsWith(' ') || part.startsWith('\t')) {
      if (line.length < longestLine) line += part.slice(1, 1 + longestLine - line.length);
      continue;
    }
    if (line !== '') yield line;
    line = part.slice(0, longestLine);
  }
  if (line !== '') yield line;
}

interface Property {
  /** In capitals, as names mean the same in any case. */
  name: string;
  /** Its parameters as they are written, such as `;TZID=Europe/Brussels`. */
  parameters: string;
  value: string;
}

/** A line as a property, or undefined if it isn't one. A colon in quotes belongs to a parameter. */
function propertyOf(line: string): Property | undefined {
  let quoted = false;
  let nameEnd = -1;
  for (let i = 0; i < line.length; i++) {
    const character = line[i];
    if (character === '"') quoted = !quoted;
    if (quoted) continue;
    if (character === ';' && nameEnd < 0) nameEnd = i;
    if (character !== ':') continue;
    const end = nameEnd < 0 ? i : nameEnd;
    return {
      name: line.slice(0, end).trim().toUpperCase(),
      parameters: line.slice(end, i),
      value: line.slice(i + 1).trim(),
    };
  }
  return undefined;
}

/** What is read of an entry: the first of each property. */
type Entry = Map<string, Property>;

/**
 * The entries of a calendar file, without the parts within them, such as an alarm, or an error.
 * Every part has to end, so a file that broke off is refused instead of missing dates unnoticed.
 */
function entriesOf(text: string): Entry[] | 'too-large' | 'unreadable' {
  const within: string[] = [];
  const entries: Entry[] = [];
  let calendars = 0;
  for (const line of unfolded(text)) {
    const property = propertyOf(line);
    if (!property) continue;
    const part = property.value.toUpperCase();
    if (property.name === 'BEGIN') {
      if (within.length === 0) {
        if (part !== 'VCALENDAR') return 'unreadable';
        calendars++;
      }
      if (within.length === 1 && part === 'VEVENT') {
        if (entries.length === calendarFile.entries) return 'too-large';
        entries.push(new Map());
      }
      within.push(part);
    } else if (property.name === 'END') {
      if (within.pop() !== part) return 'unreadable';
    } else if (within.length === 2 && within[1] === 'VEVENT') {
      const entry = entries.at(-1);
      if (entry && !entry.has(property.name)) entry.set(property.name, property);
    }
  }
  return calendars > 0 && within.length === 0 ? entries : 'unreadable';
}

/** A backslash, semicolon, comma or line break in a text value (RFC 5545 §3.3.11). */
const escapes = /\\([\\;,nN])/g;
const spaces = /\s+/g;
const controls = /\p{Cc}/gu;

/** Characters that turn the direction of the text around them, which a title has no need of. */
const directions = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The title of an entry as plain text on one line. */
function titleOf(entry: Entry): string {
  return (entry.get('SUMMARY')?.value ?? '')
    .replace(escapes, (_, escaped: string) => (escaped.toLowerCase() === 'n' ? ' ' : escaped))
    .replace(spaces, ' ')
    .replace(controls, '')
    .replace(directions, '')
    .toWellFormed()
    .normalize()
    .trim();
}

/** A title cut to the limit, never within a character. */
function shortened(title: string): string {
  if (title.length <= calendarFile.title) return title;
  let cut = '';
  for (const { segment } of characters.segment(title)) {
    if (cut.length + segment.length >= calendarFile.title) break;
    cut += segment;
  }
  return `${cut}…`;
}

/** A day, or a day and time, which is in UTC with a `Z` (RFC 5545 §3.3.4, §3.3.5). */
const dayAndTime = /^(\d{8})(?:T(\d{6})(Z?))?$/;

const zoneParameter = /;TZID="?([^";]+)/i;

/** A time zone by its name in the time zone database; Outlook has names of its own. */
const zoneName = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)*$/;

/** The moment `date` and `time` are in `zone`, or undefined if there is no such time zone. */
function momentIn(zone: string, date: Temporal.PlainDate, time: Temporal.PlainTime) {
  if (!zoneName.test(zone)) return undefined;
  try {
    return date.toZonedDateTime({ timeZone: zone, plainTime: time });
  } catch {
    return undefined;
  }
}

/**
 * The day an entry starts on in `timeZone`, or undefined if it can't be read. A time without a time
 * zone, or in one that isn't known, counts for the day as it is written.
 */
function dayOf(entry: Entry, timeZone: string): Temporal.PlainDate | undefined {
  const start = entry.get('DTSTART');
  const [, day, time, utc] = dayAndTime.exec(start?.value.toUpperCase() ?? '') ?? [];
  if (!start || !day) return undefined;
  try {
    const date = Temporal.PlainDate.from(day);
    if (!time) return date;
    const at = Temporal.PlainTime.from(`T${time}`);
    const zone = utc ? 'UTC' : (zoneParameter.exec(start.parameters)?.[1] ?? '');
    return momentIn(zone, date, at)?.withTimeZone(timeZone).toPlainDate() ?? date;
  } catch {
    // The format allows days and times that don't exist.
    return undefined;
  }
}

/** What makes an entry one of several: a rule, more dates, or a change to one of them. */
const repeats = ['RRULE', 'RDATE', 'RECURRENCE-ID'];

/**
 * The titles of the calendar file `text`, such as a waste collection's, each with its days in
 * `timeZone` that a schedule can have, given `today` (ADR-0042 §1, §2). An entry counts for the
 * day it starts on, and the same title on the same day counts once; a cancelled entry doesn't count.
 */
export function readCalendarFile(
  text: string,
  { timeZone, today }: { timeZone: string; today: Temporal.PlainDate },
): CalendarFile {
  const entries = entriesOf(text);
  if (typeof entries === 'string') return { ok: false, error: entries };
  const { earliest, latest } = scheduleDateRange(today);
  const titles = new Map<string, Map<string, Temporal.PlainDate>>();
  let repeating = 0;
  let unreadable = 0;
  for (const entry of entries) {
    if (entry.get('STATUS')?.value.toUpperCase() === 'CANCELLED') continue;
    if (repeats.some((name) => entry.has(name))) {
      repeating++;
      continue;
    }
    const day = dayOf(entry, timeZone);
    if (!day) {
      unreadable++;
      continue;
    }
    if (Temporal.PlainDate.compare(day, earliest) < 0) continue;
    if (Temporal.PlainDate.compare(day, latest) > 0) continue;
    const title = titleOf(entry);
    const dates = titles.get(title) ?? new Map<string, Temporal.PlainDate>();
    titles.set(title, dates.set(day.toString(), day));
  }
  return {
    ok: true,
    titles: Array.from(titles, ([title, dates]) => ({
      // Cut only here, so two long titles that start the same stay two.
      title: shortened(title),
      dates: [...dates.values()].toSorted((a, b) => Temporal.PlainDate.compare(a, b)),
    })),
    repeating,
    unreadable,
  };
}
