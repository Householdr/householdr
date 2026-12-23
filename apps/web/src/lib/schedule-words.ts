import type { WeekdayOfMonth } from '@householdr/domain';
import { dayText, listOf, monthName, weekdayName } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { daysIn, type RuleData, type ScheduleData } from '#lib/task-schedule.js';

/** Which of a weekday in its month, in words, such as “2nd” or “last”. */
export const whichWords: Record<WeekdayOfMonth, () => string> = {
  1: m['schedule.first'],
  2: m['schedule.second'],
  3: m['schedule.third'],
  4: m['schedule.fourth'],
  [-1]: m['schedule.last'],
};

/** The day of the year `day` (`MM-DD`) in `locale`, such as “3 March”. */
function dayOfYear(date: string, locale: string) {
  const [month = Number.NaN, day = Number.NaN] = date.split('-').map(Number);
  const format = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  // A year with a 29 February.
  return format.format(Date.UTC(2028, month - 1, day));
}

/**
 * A rule of the advanced editor in words, with its part of the year if it has one, such as “every
 * Tuesday from July to August” or “every Tuesday from 15 June to 15 September” (ADR-0004 §2).
 */
function ruleWords(rule: RuleData, locale: string) {
  const words = datesWords(rule, locale);
  if (rule.kind === 'year' || !rule.season) return words;
  const { from, to } = rule.season;
  const [fromMonth = 0, fromDay] = from.split('-').map(Number);
  const [toMonth = 0, toDay] = to.split('-').map(Number);
  if (fromDay !== 1 || toDay !== daysIn(toMonth)) {
    const days = { from: dayOfYear(from, locale), to: dayOfYear(to, locale) };
    return m['schedule.season']({ rule: words, ...days });
  }
  const month = monthName(fromMonth, locale);
  if (fromMonth === toMonth) return m['schedule.season-month']({ rule: words, month });
  return m['schedule.season']({ rule: words, from: month, to: monthName(toMonth, locale) });
}

/** The dates of a rule in words, such as “every 2nd and 4th Tuesday of the month”. */
function datesWords(rule: RuleData, locale: string) {
  switch (rule.kind) {
    case 'weeks': {
      const days = listOf(
        rule.days.toSorted((a, b) => a - b).map((day) => weekdayName(day, locale)),
        locale,
      );
      return m['schedule.weeks']({ count: rule.every, days });
    }
    case 'months':
      return m['schedule.months']({ count: rule.every, day: Number(rule.start.slice(8)) });
    case 'weekdays-of-month': {
      const order = (n: WeekdayOfMonth) => (n < 0 ? 5 : n);
      const which = rule.which.toSorted((a, b) => order(a) - order(b)).map((n) => whichWords[n]());
      const day = weekdayName(rule.day, locale);
      return m['schedule.weekdays-of-month']({
        count: rule.every,
        which: listOf(which, locale),
        day,
      });
    }
    case 'year':
      return m['schedule.year']({ date: dayOfYear(rule.start.slice(5), locale) });
  }
}

/**
 * An advanced schedule in words, never as its rules (ADR-0004 §3, clarification): “Every 2nd and
 * 4th Tuesday of the month and every Wednesday; also on 24 December 2026; not on 11 November
 * 2026”.
 */
export function scheduleWords(schedule: ScheduleData, locale: string) {
  const days = (dates: readonly string[]) =>
    listOf(
      dates.toSorted().map((date) => dayText(date, locale)),
      locale,
    );
  const parts = [];
  if (schedule.rules.length > 0) {
    parts.push(
      listOf(
        schedule.rules.map((rule) => ruleWords(rule, locale)),
        locale,
      ),
    );
  }
  if (schedule.extraDates.length > 0) {
    const dates = days(schedule.extraDates);
    parts.push(parts.length > 0 ? m['schedule.also-on']({ dates }) : m['schedule.on']({ dates }));
  }
  if (schedule.exceptionDates.length > 0) {
    parts.push(m['schedule.not-on']({ dates: days(schedule.exceptionDates) }));
  }
  const words = parts.join('; ');
  return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
}
