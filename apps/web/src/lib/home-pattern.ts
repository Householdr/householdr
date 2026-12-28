import type { HomePattern, Window } from '@householdr/domain';
import { clockTime, listOf, momentsBetween, weekdayName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';

/** What the form for when a member is usually here shows, as its fields send it (UI-10). */
export interface PatternValues {
  kind: string;
  days: string[];
  fromDay: string;
  start: string;
  from: string;
  toDay: string;
  to: string;
}

/** A pattern as page data: its days, and its times as `HH:MM`. */
export type PatternData =
  | { kind: 'days'; days: number[]; from: string; to: string }
  | { kind: 'week' | 'fortnight'; fromDay: number; from: string; toDay: number; to: string };

/** A time from one moment to another, as page data: in epoch milliseconds, in `timeZone`. */
export interface TimeHere {
  start: number;
  end: number;
  timeZone: string;
}

/** A form nobody filled in yet: the weekend, as someone who is only here then. */
const blank: PatternValues = {
  kind: 'week',
  days: [],
  fromDay: '5',
  start: '',
  from: '18:00',
  toDay: '7',
  to: '18:00',
};

/**
 * The form's times once shape `kind` is chosen: whole days for the same days every week and evening to
 * evening for the others, unless they were changed from what the other shape starts with.
 */
export function timesFor(kind: string, { from, to }: Pick<PatternValues, 'from' | 'to'>) {
  const [start, others] = kind === 'days' ? ['00:00', '18:00'] : ['18:00', '00:00'];
  return from === others && to === others ? { from: start, to: start } : { from, to };
}

const time = (at: Temporal.PlainTime) => at.toString({ smallestUnit: 'minute' });

/** The form's values for `pattern`, or for a first one. */
export function patternValues(pattern: HomePattern | undefined): PatternValues {
  if (!pattern) return blank;
  const own = { ...blank, kind: pattern.kind, from: time(pattern.from), to: time(pattern.to) };
  if (pattern.kind === 'days') return { ...own, days: pattern.days.map(String) };
  const toDay = String(pattern.toDay);
  return pattern.kind === 'week'
    ? { ...own, fromDay: String(pattern.fromDay), toDay }
    : { ...own, start: pattern.start.toString(), toDay };
}

/** The pattern the form's values say, for the use case to check: only the fields of its shape. */
export function patternInput({ kind, days, fromDay, start, from, toDay, to }: PatternValues) {
  const end = { toDay: Number(toDay), from, to };
  if (kind === 'days') return { kind, days: days.map(Number), from, to };
  return kind === 'week' ? { kind, fromDay: Number(fromDay), ...end } : { kind, start, ...end };
}

export function patternData(pattern: HomePattern): PatternData {
  const times = { from: time(pattern.from), to: time(pattern.to) };
  if (pattern.kind === 'days') return { kind: pattern.kind, days: [...pattern.days], ...times };
  const { kind, toDay } = pattern;
  const fromDay = kind === 'week' ? pattern.fromDay : pattern.start.dayOfWeek;
  return { kind, fromDay, toDay, ...times };
}

export const timeHere = ({ start, end }: Window): TimeHere => ({
  start: start.epochMilliseconds,
  end: end.epochMilliseconds,
  timeZone: start.timeZoneId,
});

/** A pattern in words, such as “Every other week, from Friday 18:00 to Sunday 18:00”. */
export function patternWords(pattern: PatternData, locale: string) {
  const [from, to] = [clockTime(pattern.from, locale), clockTime(pattern.to, locale)];
  if (pattern.kind === 'days') {
    const days = listOf(
      pattern.days.toSorted((a, b) => a - b).map((day) => weekdayName(day, locale)),
      locale,
    );
    if (pattern.from === '00:00' && pattern.to === '00:00')
      return m['pattern.whole-days']({ days });
    return pattern.to > pattern.from
      ? m['pattern.days']({ days, from, to })
      : m['pattern.nights']({ days, from, to });
  }
  const span = {
    fromDay: weekdayName(pattern.fromDay, locale),
    from,
    toDay: weekdayName(pattern.toDay, locale),
    to,
  };
  return pattern.kind === 'week' ? m['pattern.week'](span) : m['pattern.fortnight'](span);
}

/** A time someone is here in words, such as “Friday 9 October at 18:00 – Sunday 11 October at 18:00”. */
export const timeHereWords = ({ start, end, timeZone }: TimeHere, locale: string) =>
  momentsBetween(start, end, timeZone, locale);
