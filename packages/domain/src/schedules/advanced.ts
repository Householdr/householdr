import { expand } from './expand';
import type { Rule, Schedule, Season } from './schedule';

/** A day of the week, from Monday (1) to Sunday (7), as Temporal numbers them. */
export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Which of a weekday in its month: the 1st to the 4th, or the last (-1). */
export type WeekdayOfMonth = 1 | 2 | 3 | 4 | -1;

/**
 * A rule as the advanced editor builds it (ADR-0004 §3, clarifications): every N weeks on one or
 * more weekdays; every N months, or every year, on the day of its first time; or every N months on
 * the 1st to the 4th or last of a weekday. Each starts on its first time, and all but a yearly one
 * can keep to a season.
 */
export type AdvancedRule =
  | {
      kind: 'weeks';
      every: number;
      days: readonly Weekday[];
      start: Temporal.PlainDate;
      season?: Season;
    }
  | { kind: 'months'; every: number; start: Temporal.PlainDate; season?: Season }
  | {
      kind: 'weekdays-of-month';
      every: number;
      which: readonly WeekdayOfMonth[];
      day: Weekday;
      start: Temporal.PlainDate;
      season?: Season;
    }
  | { kind: 'year'; start: Temporal.PlainDate };

/** The limits of the advanced editor (ADR-0004 §3, clarifications). */
export const advancedSchedule = {
  rules: 5,
  /** A weekly collection for two years, as a calendar file gives them (ADR-0042 §2). */
  extraDates: 120,
  exceptionDates: 50,
  weeks: 52,
  months: 12,
} as const;

export const weekdays: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];
export const weekdaysOfMonth: readonly WeekdayOfMonth[] = [1, 2, 3, 4, -1];

const byDay = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const positive = /^[1-9]\d*$/;
const weekdayOfMonth = /^(-1|[1-4])(MO|TU|WE|TH|FR|SA|SU)$/;

/** The `BYDAY` code of a weekday. */
const code = (day: Weekday): string => byDay[day - 1] ?? '';

/** The weekday of a `BYDAY` code, or undefined. */
const weekdayOf = (text: string) => weekdays.find((day) => code(day) === text);

/** The 1st to the 4th first, and the last after them. */
const inMonthOrder = (a: WeekdayOfMonth, b: WeekdayOfMonth) => (a < 0 ? 5 : a) - (b < 0 ? 5 : b);

/** The season of a rule, if it has one, to copy to another form of it. */
const seasonOf = (rule: AdvancedRule | Rule) =>
  'season' in rule && rule.season ? { season: rule.season } : {};

/** The rule an advanced one compiles to, with its days in order; never shown to anyone. */
export function advancedRule(rule: AdvancedRule): Rule {
  const interval = (every: number) => (every > 1 ? `;INTERVAL=${String(every)}` : '');
  const first = { start: rule.start, ...seasonOf(rule) };
  switch (rule.kind) {
    case 'weeks': {
      const on = rule.days.toSorted((a, b) => a - b).map(code);
      return { rrule: `FREQ=WEEKLY${interval(rule.every)};BYDAY=${on.join(',')}`, ...first };
    }
    case 'months':
      return { rrule: `FREQ=MONTHLY${interval(rule.every)}`, ...first };
    case 'weekdays-of-month': {
      const on = rule.which.toSorted(inMonthOrder).map((nth) => String(nth) + code(rule.day));
      return { rrule: `FREQ=MONTHLY${interval(rule.every)};BYDAY=${on.join(',')}`, ...first };
    }
    case 'year':
      return { rrule: 'FREQ=YEARLY', ...first };
  }
}

/**
 * A rule read back as the advanced editor built it, so nobody sees `RRULE` syntax (ADR-0004 §3).
 * Undefined for any other rule, such as a daily one or a yearly one with a season.
 */
export function advancedRuleOf(rule: Rule): AdvancedRule | undefined {
  const parts = new Map(rule.rrule.split(';').map((part) => part.split('=') as [string, string]));
  if ([...parts.keys()].some((key) => !['FREQ', 'INTERVAL', 'BYDAY'].includes(key))) {
    return undefined;
  }
  const interval = parts.get('INTERVAL');
  if (interval !== undefined && !positive.test(interval)) return undefined;
  const every = Number(interval ?? 1);
  const days = parts.get('BYDAY')?.split(',');
  const first = { start: rule.start, ...seasonOf(rule) };
  switch (parts.get('FREQ')) {
    case 'WEEKLY': {
      const on = days?.map(weekdayOf);
      if (!on || on.some((day) => day === undefined)) return undefined;
      return { kind: 'weeks', every, days: on as Weekday[], ...first };
    }
    case 'MONTHLY': {
      if (!days) return { kind: 'months', every, ...first };
      const parsed = days.map((day) => weekdayOfMonth.exec(day));
      const day = weekdayOf(parsed[0]?.[2] ?? '');
      if (!day || parsed.some((match) => match?.[2] !== code(day))) return undefined;
      const which = parsed.map((match) => Number(match?.[1]) as WeekdayOfMonth);
      return { kind: 'weekdays-of-month', every, which, day, ...first };
    }
    case 'YEARLY':
      if (interval !== undefined || days || rule.season) return undefined;
      return { kind: 'year', start: rule.start };
    default:
      return undefined;
  }
}

/**
 * Whether an advanced rule keeps to the editor's limits: N within them, its days each once, and a
 * season, if it has one, that leaves it a date.
 */
export function isAdvancedRule(rule: AdvancedRule): boolean {
  const every = (max: number) =>
    'every' in rule && Number.isInteger(rule.every) && rule.every >= 1 && rule.every <= max;
  const distinct = (list: readonly unknown[]) =>
    list.length > 0 && new Set(list).size === list.length;
  switch (rule.kind) {
    case 'weeks':
      return every(advancedSchedule.weeks) && distinct(rule.days) && hasDates(rule);
    case 'months':
      return every(advancedSchedule.months) && hasDates(rule);
    case 'weekdays-of-month':
      return every(advancedSchedule.months) && distinct(rule.which) && hasDates(rule);
    case 'year':
      return true;
  }
}

/**
 * Whether a rule's season leaves it a date within two years of its first time: every 12 months from
 * 15 October has none in July (ADR-0004 §3, clarification).
 */
function hasDates(rule: AdvancedRule): boolean {
  const compiled = advancedRule(rule);
  if (!compiled.season) return true;
  const schedule = { rules: [compiled], extraDates: [], exceptionDates: [] };
  return expand(schedule, rule.start, rule.start.add({ years: 2 })).length > 0;
}

/** A schedule as the advanced editor builds it: its rules, extra dates and exception dates. */
export interface AdvancedSchedule {
  rules: readonly AdvancedRule[];
  extraDates: readonly Temporal.PlainDate[];
  exceptionDates: readonly Temporal.PlainDate[];
}

/** The schedule an advanced one compiles to. */
export function scheduleOfAdvanced(advanced: AdvancedSchedule): Schedule {
  return { ...advanced, rules: advanced.rules.map(advancedRule) };
}

/** A schedule read back as the advanced editor built it, or undefined if it can't be. */
export function advancedScheduleOf(schedule: Schedule): AdvancedSchedule | undefined {
  const rules = schedule.rules.map(advancedRuleOf);
  if (rules.some((rule) => rule === undefined)) return undefined;
  return { ...schedule, rules: rules as AdvancedRule[] };
}

/**
 * Whether a schedule of the advanced editor can be saved (ADR-0004 §3, clarifications): up to five
 * rules, each within the limits; up to 120 extra dates (ADR-0042 §2) and 50 exception dates, each once; and at least one
 * rule or extra date. Its first times and dates are checked on their own (`isStartDay`,
 * `isScheduleDate`).
 */
export function isAdvancedSchedule(advanced: AdvancedSchedule): boolean {
  const { rules, extraDates, exceptionDates } = advanced;
  const once = (dates: readonly Temporal.PlainDate[], most: number) =>
    dates.length <= most && new Set(dates.map((date) => date.toString())).size === dates.length;
  return (
    rules.length <= advancedSchedule.rules &&
    rules.every(isAdvancedRule) &&
    once(extraDates, advancedSchedule.extraDates) &&
    once(exceptionDates, advancedSchedule.exceptionDates) &&
    (rules.length > 0 || extraDates.length > 0)
  );
}

/**
 * The days a new extra or exception date can be on, given `today` in the household's time zone:
 * from today up to two years on (ADR-0004 §3, clarification).
 */
export function scheduleDateRange(today: Temporal.PlainDate) {
  return { earliest: today, latest: today.add({ years: 2 }) };
}

/**
 * Whether `date` can be an extra or exception date, given `today`: a day within
 * `scheduleDateRange(today)`, or, when a schedule changes, one of the dates it has already
 * (`kept`), which may have passed (ADR-0004 §3, clarification).
 */
export function isScheduleDate(
  date: Temporal.PlainDate,
  today: Temporal.PlainDate,
  kept: readonly Temporal.PlainDate[] = [],
): boolean {
  if (kept.some((day) => day.equals(date))) return true;
  const { earliest, latest } = scheduleDateRange(today);
  return (
    Temporal.PlainDate.compare(date, earliest) >= 0 && Temporal.PlainDate.compare(date, latest) <= 0
  );
}
