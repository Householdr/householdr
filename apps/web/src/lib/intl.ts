// Names and values the browser's own Intl writes, so none is written by hand (ADR-0008 §6, UI-22).
// Each takes the locale that `formattingLocale` gives, which every page has from the root layout.

import { dateText } from '@householdr/domain';
import { m } from '#lib/paraglide/messages.js';

/**
 * The locale values are written in (ADR-0008 §6): the page's language with the country of the
 * account's culture, such as `en-BE` for an English page and an `nl-BE` account, or the page's
 * language alone for someone not signed in. The text is in the page's language, so a date or a
 * name inside a sentence stays in that language instead of switching to the culture's, yet it
 * follows the culture's conventions: the order of day and month, the clock, the separators. A
 * culture whose language isn't offered reads English with its own country's dates (ADR-0016 §1).
 */
export function formattingLocale(pageLanguage: string, culture: string | null) {
  const region = culture === null ? undefined : new Intl.Locale(culture).region;
  return region === undefined ? pageLanguage : new Intl.Locale(pageLanguage, { region }).toString();
}

/** The country `code` (ISO 3166-1 alpha-2) in `locale`, such as “Belgium”. */
export function countryName(code: string, locale: string) {
  return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
}

/**
 * The calendar day `date` (`YYYY-MM-DD`) in `locale`, such as “Thursday, October 8, 2026”. It is
 * already a day in the household's time zone, such as a planned absence's, so no zone shifts it.
 */
export function calendarDay(date: string, locale: string) {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  return dateText(format, Date.UTC(year, month - 1, day));
}

/** The language `code` in its own name, such as “Nederlands” (ADR-0016 §2). */
export function languageName(code: string) {
  const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
  // Some languages write their own name in lower case, such as “français”; a list starts each
  // with a capital.
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
}

/** The day of the week `day`, 1 for Monday to 7 for Sunday, in `locale`. */
export function weekdayName(day: number, locale: string) {
  // 5 October 2026 is a Monday.
  const date = Date.UTC(2026, 9, 4 + day);
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(date);
}

/** The day of the week of a day of the calendar, `YYYY-MM-DD`, in `locale`, such as “Monday”. */
export function weekdayOn(day: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(utc(day));
}

/** The month `month`, 1 for January to 12 for December, in `locale`. */
export function monthName(month: number, locale: string) {
  const date = Date.UTC(2026, month - 1, 1);
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(date);
}

/**
 * The time zone `timeZone`, an IANA name, by its city and its name in `locale`, such as
 * “Brussels (Central European Time)”; where Intl has no name for a zone, its offset, such as
 * “GMT+03:00”, takes the name's place. The city is the last part of the IANA name, with spaces
 * for its underscores: Intl doesn't translate cities, so it stays as the IANA name writes it, also
 * on a Dutch page. The name is the zone's at `at` (epoch milliseconds), now unless given: a zone's
 * name follows its rules, which change over the years.
 */
export function timeZoneName(timeZone: string, locale: string, at = Date.now()) {
  const city = (timeZone.split('/').at(-1) ?? timeZone).replaceAll('_', ' ');
  const zone = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value;
  return zone === undefined ? city : m['time-zone.name']({ city, zone });
}

/** `percent` (such as 36) as a percentage in `locale`, such as “36%” or “36 %”. */
export function percentage(percent: number, locale: string) {
  return new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100);
}

/** The days from `first` to `last` (`YYYY-MM-DD`) in `locale`, such as “12–18 October 2026”. */
export function calendarDays(first: string, last: string, locale: string) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' });
  return dateText(format, utc(first), utc(last));
}

/**
 * The day `first`, or the days from it to `last` (`YYYY-MM-DD`), in `locale`, with the year only when
 * one of them is six months or more from `now` (ADR-0049 §9), such as “12–18 October”. A date of birth
 * and a policy's dates always have their year: `dayText`.
 */
export function nearDays(
  { first, last = first }: { first: string; last?: string },
  locale: string,
  now = Date.now(),
) {
  const away = (months: number) => {
    const day = new Date(now);
    day.setUTCMonth(day.getUTCMonth() + months);
    return day.toISOString().slice(0, 10);
  };
  const near = first > away(-6) && last < away(6);
  const format = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: near ? undefined : 'numeric',
    timeZone: 'UTC',
  });
  // Over New Year, a range would have both years all the same.
  return near && first.slice(0, 4) !== last.slice(0, 4)
    ? `${dateText(format, utc(first))} – ${dateText(format, utc(last))}`
    : dateText(format, utc(first), utc(last));
}

// A calendar day as the instant it starts in UTC, which formats as that day in UTC.
const utc = (day: string) => {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return Date.UTC(year, month - 1, date);
};

/** A number of minutes in words, in `locale`, such as “30 minutes”. */
export function minutesText(minutes: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: 'minute',
    unitDisplay: 'long',
  }).format(minutes);
}

/** An amount of time in hours and minutes, in `locale`, such as “2 hours 15 minutes”. */
export function timeText(minutes: number, locale: string) {
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return minutesText(minutes, locale);
  const whole = new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'long' });
  const left = minutes % 60;
  const parts = [whole.format(hours), ...(left > 0 ? [minutesText(left, locale)] : [])];
  // Without the comma that a list of units has in Dutch.
  return parts.join(' ');
}

/** How hard a task is, as a factor in `locale`, such as “1.5”. */
export function factorText(factor: number, locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(factor);
}

/** A day of the calendar, `YYYY-MM-DD`, in words in `locale`, such as “12 October 2026”. */
export function dayText(day: string, locale: string) {
  const [year = Number.NaN, month = Number.NaN, date = Number.NaN] = day.split('-').map(Number);
  // A day has no time zone; UTC keeps it the same day wherever it is read.
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' });
  return dateText(format, Date.UTC(year, month - 1, date));
}

/** A day of the calendar, `YYYY-MM-DD`, in full in `locale`, such as “Monday 12 October 2026”. */
export function fullDay(day: string, locale: string) {
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  return dateText(format, utc(day));
}

/** The calendar day `date` (`YYYY-MM-DD`) in `locale`, with its weekday, such as “Wednesday 14 October”. */
export function weekDay(date: string, locale: string) {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  return dateText(format, utc(date));
}

/**
 * The moment `at` (epoch milliseconds) in `timeZone`, in `locale`, such as “Sunday 11 October 2026
 * at 12:00”.
 */
export function dayAndTime(at: number, timeZone: string, locale: string) {
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone,
  });
  return dateText(format, at);
}

/** `items` as a list in `locale`, such as “Sam, Kim and Lee” (UI-21). */
export function listOf(items: readonly string[], locale: string) {
  return new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);
}

/** The weekday and time of `at` (epoch milliseconds) in `timeZone`, in `locale`, such as “Tuesday 18:00”. */
export function dayTime(at: number, timeZone: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(at);
}

/** Whether `one` and `other` (epoch milliseconds) are on the same day in `timeZone`. */
export function onSameDay(one: number, other: number, timeZone: string) {
  const format = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeZone });
  return format.format(one) === format.format(other);
}

/** The time of day of `at` (epoch milliseconds) in `timeZone`, in `locale`, such as “18:30”. */
export function timeOf(at: number, timeZone: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(at);
}

/** A whole number with its sign in `locale`, such as “+12”, “-30” or “0”. */
export function signed(value: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    signDisplay: 'exceptZero',
    maximumFractionDigits: 0,
  }).format(value);
}

/** A time of day, `HH:MM`, in `locale`, such as “21:30” or “9:30 PM”. */
export function clockTime(time: string, locale: string) {
  const [hours = Number.NaN, minutes = Number.NaN] = time.split(':').map(Number);
  // A time of day has no zone; UTC keeps it the same time wherever it is read.
  return new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone: 'UTC' }).format(
    Date.UTC(2000, 0, 1, hours, minutes),
  );
}

/**
 * From `start` to `end` (epoch milliseconds) in `timeZone`, in `locale`, with their weekdays, such
 * as “Friday 9 October at 18:00 – Sunday 11 October at 18:00”.
 */
export function momentsBetween(start: number, end: number, timeZone: string, locale: string) {
  const format = new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
  return dateText(format, start, end);
}
