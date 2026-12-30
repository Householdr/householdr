import type { Repeat, TaskSummary } from '@householdr/application';
import {
  advancedSchedule,
  weekdays,
  weekdaysOfMonth,
  type AdvancedRule,
  type Weekday,
  type WeekdayOfMonth,
} from '@householdr/domain';

/** The part of the year a rule keeps to as page data: its first and last day as `MM-DD`. */
interface SeasonData {
  from: string;
  to: string;
}

/** A rule of an advanced schedule as page data: its first time as `YYYY-MM-DD` (ADR-0004 §3). */
export type RuleData =
  | { kind: 'weeks'; every: number; days: readonly Weekday[]; start: string; season?: SeasonData }
  | { kind: 'months'; every: number; start: string; season?: SeasonData }
  | {
      kind: 'weekdays-of-month';
      every: number;
      which: readonly WeekdayOfMonth[];
      day: Weekday;
      start: string;
      season?: SeasonData;
    }
  | { kind: 'year'; start: string };

/** An advanced schedule as page data: its days as `YYYY-MM-DD` (ADR-0004 §3). */
export interface ScheduleData {
  rules: RuleData[];
  extraDates: string[];
  exceptionDates: string[];
}

/** An advanced schedule as page data. */
export const scheduleData = (schedule: NonNullable<TaskSummary['schedule']>): ScheduleData => ({
  rules: schedule.rules.map((rule: AdvancedRule): RuleData => {
    const start = rule.start.toString();
    if (rule.kind === 'year') return { kind: 'year', start };
    const { season, ...rest } = rule;
    if (!season) return { ...rest, start };
    return { ...rest, start, season: { from: season.from.toString(), to: season.to.toString() } };
  }),
  extraDates: schedule.extraDates.map(String),
  exceptionDates: schedule.exceptionDates.map(String),
});

/** The kinds of rule the advanced editor offers, in the order it lists them (ADR-0004 §3). */
export const ruleKinds = ['weeks', 'months', 'weekdays-of-month', 'year'] as const;

/** A rule's fields as its form shows and sends them. */
export interface RuleValues {
  kind: string;
  every: string;
  days: string[];
  which: string[];
  day: string;
  start: string;
  /** `on` if it keeps to part of the year, from and to a day of a month, both numbers as text. */
  seasonal: string;
  seasonFromDay: string;
  seasonFromMonth: string;
  seasonToDay: string;
  seasonToMonth: string;
}

/** An advanced schedule's fields as its form shows and sends them. */
export interface ScheduleValues {
  rules: RuleValues[];
  extraDates: string[];
  exceptionDates: string[];
}

/** The fields of a new rule: every week, from `start`, or empty to give, on days still to choose. */
export const newRule = (start: string): RuleValues => ({
  kind: 'weeks',
  every: '1',
  days: [],
  which: [],
  day: '1',
  start,
  // The whole year, to narrow down.
  seasonal: '',
  seasonFromDay: '1',
  seasonFromMonth: '1',
  seasonToDay: '31',
  seasonToMonth: '12',
});

/** The season fields of a rule that keeps to `season`. */
function seasonValues({ from, to }: SeasonData) {
  const [seasonFromMonth, seasonFromDay] = from.split('-').map((part) => String(Number(part)));
  const [seasonToMonth, seasonToDay] = to.split('-').map((part) => String(Number(part)));
  return { seasonal: 'on', seasonFromDay, seasonFromMonth, seasonToDay, seasonToMonth };
}

/** How many days a month has, 29 for February: a season may name 29 February (ADR-0004 §3). */
export const daysIn = (month: number) => new Date(Date.UTC(2028, month, 0)).getUTCDate();

/** A day of the year as `MM-DD`, whether or not it exists. */
const monthAndDay = /^\d{2}-\d{2}$/;

/** Whether both ends of a season are days of the year, as typed so far. */
const isSeason = (season: SeasonData) =>
  [season.from, season.to].every((end) => {
    const [month = 0, day = 0] = monthAndDay.test(end) ? end.split('-').map(Number) : [];
    return month >= 1 && month <= 12 && day >= 1 && day <= daysIn(month);
  });

/**
 * The season a rule's fields give, or nothing for the whole year. A day after its month's last, such
 * as the 31st left from another month, is that last day (ADR-0004 §3, clarification).
 */
function seasonInput(rule: RuleValues): { season?: SeasonData } {
  if (rule.seasonal !== 'on') return {};
  const dayOfYear = (month: string, day: string) => {
    const last = daysIn(Number(month));
    return `${month.padStart(2, '0')}-${(Number(day) > last ? String(last) : day).padStart(2, '0')}`;
  };
  return {
    season: {
      from: dayOfYear(rule.seasonFromMonth, rule.seasonFromDay),
      to: dayOfYear(rule.seasonToMonth, rule.seasonToDay),
    },
  };
}

/**
 * The schedule fields of a task's form: those of its advanced schedule, or one new rule from
 * `today`, for a task that gets one.
 */
export function scheduleValues(schedule: ScheduleData | undefined, today: string): ScheduleValues {
  if (!schedule) return { rules: [newRule(today)], extraDates: [], exceptionDates: [] };
  return {
    rules: schedule.rules.map((rule) => ({
      ...newRule(rule.start),
      kind: rule.kind,
      every: 'every' in rule ? String(rule.every) : '1',
      ...(rule.kind === 'weeks' && { days: rule.days.map(String) }),
      ...(rule.kind === 'weekdays-of-month' && {
        which: rule.which.map(String),
        day: String(rule.day),
      }),
      ...('season' in rule && rule.season && seasonValues(rule.season)),
    })),
    extraDates: [...schedule.extraDates],
    exceptionDates: [...schedule.exceptionDates],
  };
}

/** A simple frequency's rule in the advanced editor, where it isn't every week's. */
const rulesOfFrequencies: Partial<Record<Repeat, Partial<RuleValues>>> = {
  biweekly: { every: '2' },
  monthly: { kind: 'months' },
  'tri-monthly': { kind: 'months', every: '3' },
  yearly: { kind: 'year' },
};

/**
 * The schedule fields of a task that follows an outside calendar (ADR-0007 §2 step 5): those of
 * its advanced schedule, or its simple frequency as a rule. Its weekdays and its first date, which
 * picks the weeks or the day that count, are left to give: the task's first time may be the day it
 * was added, which says nothing about the calendar's.
 */
export function calendarValues(task: {
  frequency: Repeat;
  schedule?: ScheduleData | undefined;
}): ScheduleValues {
  const values = scheduleValues(task.schedule, '');
  if (task.schedule) return values;
  return { ...values, rules: [{ ...newRule(''), ...rulesOfFrequencies[task.frequency] }] };
}

/** The texts of a form's field that are sent more than once, such as checked boxes. */
const texts = (form: FormData, field: string) =>
  form.getAll(field).filter((value): value is string => typeof value === 'string');

/** The text of a form's field, or nothing. */
const text = (form: FormData, field: string) => texts(form, field)[0] ?? '';

/**
 * The dates a form's field sent, at most one more than a schedule may have, so that too many are
 * still refused. Rows left empty go first, so that they never cost a date.
 */
function sentDates(form: FormData, field: 'extraDates' | 'exceptionDates') {
  const most = advancedSchedule[field] + 1;
  const dates = texts(form, field);
  return dates.length > most ? dates.filter(Boolean).slice(0, most) : dates;
}

/** A rule's field name in the form: `rule-0-kind` for the kind of the first. */
export const ruleField = (index: number, field: keyof RuleValues) =>
  `rule-${String(index)}-${field}`;

/**
 * The schedule fields a task's form sent, its rules in order, and its dates: of each at most one more
 * than a schedule may have, so that too many are still refused.
 */
export function sentSchedule(form: FormData): ScheduleValues {
  const rules: RuleValues[] = [];
  for (let i = 0; i <= advancedSchedule.rules && form.has(ruleField(i, 'kind')); i++) {
    rules.push({
      kind: text(form, ruleField(i, 'kind')),
      every: text(form, ruleField(i, 'every')),
      days: texts(form, ruleField(i, 'days')),
      which: texts(form, ruleField(i, 'which')),
      day: text(form, ruleField(i, 'day')),
      start: text(form, ruleField(i, 'start')),
      seasonal: text(form, ruleField(i, 'seasonal')),
      seasonFromDay: text(form, ruleField(i, 'seasonFromDay')),
      seasonFromMonth: text(form, ruleField(i, 'seasonFromMonth')),
      seasonToDay: text(form, ruleField(i, 'seasonToDay')),
      seasonToMonth: text(form, ruleField(i, 'seasonToMonth')),
    });
  }
  return {
    rules,
    extraDates: sentDates(form, 'extraDates'),
    exceptionDates: sentDates(form, 'exceptionDates'),
  };
}

/**
 * The schedule as the use cases take it: each rule with the fields of its kind, as a form without
 * scripts sends them all, and the dates that were filled in (ADR-0004 §3).
 */
function scheduleInput(values: ScheduleValues) {
  const numbers = (list: string[]) => list.map(Number);
  return {
    rules: values.rules.map((rule) => {
      const { kind, every, days, which, day, start } = rule;
      const season = seasonInput(rule);
      if (kind === 'weeks')
        return { kind, every: Number(every), days: numbers(days), start, ...season };
      if (kind === 'months') return { kind, every: Number(every), start, ...season };
      if (kind === 'weekdays-of-month') {
        const on = { which: numbers(which), day: Number(day) };
        return { kind, every: Number(every), ...on, start, ...season };
      }
      return { kind, start };
    }),
    extraDates: values.extraDates.filter(Boolean),
    exceptionDates: values.exceptionDates.filter(Boolean),
  };
}

/**
 * The schedule fields as the use cases take them, for a task on an advanced schedule; for any
 * other, none of them, as a form without scripts sends them with any choice.
 */
export function scheduleFields(values: ScheduleValues & { frequency: string }) {
  if (values.frequency === 'advanced') return scheduleInput(values);
  return { rules: undefined, extraDates: undefined, exceptionDates: undefined };
}

/** A change to the rows of the schedule's form, which its buttons send instead of saving. */
const change = /^(add|remove)-(rule|extra|exception)(?:-(\d+))?$/;

/**
 * The schedule fields after the change a button of its form asked for, adding a rule, whose first
 * time the form fills in with today or leaves to give, or a date to fill in, or removing one; or
 * undefined if it asked for none. The page shows the form again with them, with or without scripts
 * (CODE-10).
 */
export function changedSchedule(values: ScheduleValues, asked: string): ScheduleValues | undefined {
  const [, action, row, at] = change.exec(asked) ?? [];
  if (!action || !row) return undefined;
  const index = Number(at);
  const without = <T>(list: T[]) => list.filter((_, i) => i !== index);
  if (row === 'rule') {
    const rules = action === 'add' ? [...values.rules, newRule('')] : without(values.rules);
    return { ...values, rules };
  }
  const field = row === 'extra' ? 'extraDates' : 'exceptionDates';
  return { ...values, [field]: action === 'add' ? [...values[field], ''] : without(values[field]) };
}

/** A whole number of weeks or months, as typed. */
const wholeNumber = /^[1-9]\d*$/;

/**
 * The schedule its form's fields give so far, to say in words while it is built: the rules
 * that are complete and the dates that are filled in; anything else waits.
 */
export function scheduleSoFar(values: ScheduleValues): ScheduleData {
  const days = (list: string[]) => weekdays.filter((day) => list.includes(String(day)));
  const rules = values.rules.flatMap((sent): RuleData[] => {
    const { kind, start } = sent;
    if (!start || !wholeNumber.test(sent.every || '1')) return [];
    const every = Number(sent.every || '1');
    const season = seasonInput(sent);
    if (season.season && !isSeason(season.season)) return [];
    if (kind === 'weeks') {
      const on = days(sent.days);
      return on.length > 0 ? [{ kind, every, days: on, start, ...season }] : [];
    }
    if (kind === 'weekdays-of-month') {
      const which = weekdaysOfMonth.filter((nth) => sent.which.includes(String(nth)));
      const [day] = days([sent.day]);
      return which.length > 0 && day ? [{ kind, every, which, day, start, ...season }] : [];
    }
    if (kind === 'months') return [{ kind, every, start, ...season }];
    return kind === 'year' ? [{ kind, start }] : [];
  });
  const { extraDates, exceptionDates } = scheduleInput(values);
  return { rules, extraDates, exceptionDates };
}
