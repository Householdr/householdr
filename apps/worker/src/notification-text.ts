import {
  dateText,
  partsOf,
  type NotificationAbout,
  type ReminderWindow,
  type SummarisedTask,
  type TaskName,
  type WeekSummary,
} from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';
import type { Block } from './mail';
import { templateName } from './template-names';

/**
 * The language of `culture`, and how its account's e-mails and pushes write values: jobs give the
 * culture to write in (`cultureFor`), so it is one of the app's (ADR-0016 §1, §7).
 */
export const sayIn = (culture: string) => ({ locale: partsOf(culture).language ?? baseLocale });

/**
 * The days from `first` to `last` in `locale`, such as “12–18 October 2026”, as the app writes a
 * plan's week.
 */
const daysOf = (first: Temporal.PlainDate, last: Temporal.PlainDate, locale: string) =>
  dateText(
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }),
    Date.UTC(first.year, first.month - 1, first.day),
    Date.UTC(last.year, last.month - 1, last.day),
  );

/** The day `day` for an account of `culture`, such as “12 October 2026”, as the app writes one. */
export const longDay = (day: string, culture: string) =>
  dateText(
    new Intl.DateTimeFormat(culture, { dateStyle: 'long', timeZone: 'UTC' }),
    Date.parse(day),
  );

/** The weekday and time of `at` in `locale`, such as “Tuesday 07:00”, as the app writes them. */
const dayTime = (at: Temporal.PlainDateTime, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(at.toZonedDateTime('UTC').epochMilliseconds);

/** `items` as a list in `locale`, such as “Dishes, Vacuum and Laundry”, as the app writes one. */
const listOf = (items: string[], locale: string) =>
  new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);

/**
 * A task's name for a reader of `culture`: its own, or its template's until a head renames it
 * (ADR-0016 §6).
 */
const nameIn = (culture: string) => (task: TaskName) =>
  task.name ?? templateName(task.template, sayIn(culture).locale);

/**
 * A notification's sentence, as its list says it or less, for an account of `culture`
 * (ADR-0014 §6): what a push says, and each line of a morning e-mail (§5, clarification). A former
 * member who didn't choose their name is “A former member” (ADR-0012 §6). A reminder names `most`
 * tasks at most, and says how many more there are.
 */
export function sentence(about: NotificationAbout, culture: string, most = Infinity) {
  const say = sayIn(culture);
  const nameOf = nameIn(culture);
  const days = ({ first, last }: { first: Temporal.PlainDate; last: Temporal.PlainDate }) =>
    daysOf(first, last, culture);
  switch (about.kind) {
    case 'plan.drafted':
      return m['notifications.plan-drafted']({ days: days(about.week) }, say);
    case 'plan.published':
      return about.alone
        ? m['notifications.plan-published-alone']({ days: days(about.week) }, say)
        : m['notifications.plan-published']({ days: days(about.week) }, say);
    case 'plan.changed':
      // It may count tasks of two weeks, so it names neither (§4, clarification).
      return m['notifications.plan-changed']({ count: about.count }, say);
    case 'swap.closed':
      // Never why, nor who (ADR-0018 §8).
      return m['notifications.swap-closed']({ give: nameOf(about.give) }, say);
    case 'swap.accepted':
    case 'swap.declined': {
      const member = about.member ?? m['activity.former-member']({}, say);
      const give = nameOf(about.give);
      return about.kind === 'swap.accepted'
        ? m['notifications.swap-accepted']({ member, give }, say)
        : m['notifications.swap-declined']({ member, give }, say);
    }
    case 'swap.proposed': {
      const member = about.member ?? m['activity.former-member']({}, say);
      const give = nameOf(about.give);
      const take = about.take && nameOf(about.take);
      // To someone without an account, whom the reader answers for (ADR-0047 §2).
      if (about.to !== undefined) {
        const to = about.to ?? m['activity.former-member']({}, say);
        if (about.answered)
          return m['notifications.swap-proposed-answered-to']({ member, to, give }, say);
        if (!about.applies)
          return m['notifications.swap-proposed-void-to']({ member, to, give }, say);
        return take === null
          ? m['notifications.swap-hand-off-to']({ member, to, give }, say)
          : m['notifications.swap-trade-to']({ member, to, give, take }, say);
      }
      // A closed one says so, never why (ADR-0019 §6).
      if (!about.applies) return m['notifications.swap-proposed-void']({ member, give }, say);
      return take === null
        ? m['notifications.swap-hand-off']({ member, give }, say)
        : m['notifications.swap-trade']({ member, give, take }, say);
    }
    case 'membership.ended': {
      // Only in heads' lists, so never pushed or e-mailed (ADR-0018 §8); said as the list says it.
      const member = about.member ?? m['activity.former-member']({}, say);
      return m['notifications.membership-ended']({ member }, say);
    }
    case 'guardianship.ended': {
      // Only in the guardians' lists (ADR-0029); said as the list says it.
      return about.member === null
        ? m['notifications.guardianship-ended-former']({}, say)
        : m['notifications.guardianship-ended']({ member: about.member }, say);
    }
    case 'member.came-of-age': {
      // Less than the list says: no age or birthday on a lock screen (ADR-0014 §6).
      return about.member === null
        ? m['notifications.came-of-age-elsewhere-former']({}, say)
        : m['notifications.came-of-age-elsewhere']({ member: about.member }, say);
    }
    case 'head.named':
      return m['notifications.head-named']({}, say);
    case 'head.proposed':
      return m['notifications.head-proposed']({}, say);
    case 'deletion.restored':
      return m['notifications.deletion-restored']({}, say);
    case 'deletion.started':
      return m['notifications.deletion-started']({}, say);
    case 'completion.waiting':
      return m['notifications.completion-waiting']({}, say);
    case 'daily.overview': {
      const { count, later } = about;
      if (!later) return m['notifications.daily-overview-today']({ count }, say);
      const day = {
        today: () => m['notifications.end-of-today']({}, say),
        weekday: () => weekdayOf(later.by, culture),
        date: () => dayName(later.by, culture),
      }[later.said]();
      if (count === 0) {
        const alone = { count: later.count, day };
        return later.all
          ? m['notifications.daily-overview-today-by'](alone, say)
          : m['notifications.daily-overview-today-first-by'](alone, say);
      }
      // Its own day is said once.
      const by = later.said === 'today' ? m['notifications.end-of-the-day']({}, say) : day;
      const both = { count, later: later.count, day: by };
      return later.all
        ? m['notifications.daily-overview-today-and-by'](both, say)
        : m['notifications.daily-overview-today-and-first-by'](both, say);
    }
    case 'reminder.due': {
      if (about.tasks.length === 0) return m['notifications.reminder-gone']({}, say);
      const tasks = about.tasks
        .slice(0, most)
        .map(({ until, ...task }) =>
          m['notifications.reminder-task'](
            { task: nameOf(task), until: dayTime(until, culture) },
            say,
          ),
        );
      const more = about.tasks.length - tasks.length;
      if (more > 0) tasks.push(m['notifications.reminder-more']({ count: more }, say));
      const named = listOf(tasks, culture);
      if (about.member === undefined) return m['notifications.reminder']({ tasks: named }, say);
      // Whose they are, as it is someone else who has them (§2, clarification).
      const member = about.member ?? m['activity.former-member']({}, say);
      return m['notifications.reminder-of']({ member, tasks: named }, say);
    }
  }
}

/**
 * How much of a name members wrote an e-mail or a reminder's push shows: the household's, a task's
 * or a member's (ADR-0017 §5, clarification; ADR-0014 §5, clarification).
 */
export const nameLength = 50;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `text`, cut to `length` characters with an ellipsis if it is longer, never within one. */
export function cut(text: string, length: number) {
  const characters = Array.from(graphemes.segment(text), ({ segment }) => segment);
  return characters.length <= length ? text : `${characters.slice(0, length - 1).join('')}…`;
}

/** A task's name as it is said, cut as an e-mail shows it. */
const cutTask = (task: TaskName, culture: string): TaskName => ({
  name: cut(nameIn(culture)(task), nameLength),
});

/**
 * `about`, with the names of members and tasks in it, for a reader of `culture`, cut as an
 * e-mail shows them. Each kind is named, so a new one doesn't compile until it says what of it to
 * cut.
 */
export function cutNames(about: NotificationAbout, culture: string): NotificationAbout {
  switch (about.kind) {
    case 'plan.drafted':
    case 'plan.published':
    case 'plan.changed':
    case 'head.named':
    case 'head.proposed':
    case 'deletion.started':
    case 'deletion.restored':
    case 'completion.waiting':
    case 'daily.overview':
      return about;
    case 'swap.closed':
      return { ...about, give: cutTask(about.give, culture) };
    case 'swap.proposed':
    case 'swap.accepted':
    case 'swap.declined': {
      const { member, give, take } = about;
      return {
        ...about,
        ...('to' in about && about.to ? { to: cut(about.to, nameLength) } : {}),
        member: member === null ? null : cut(member, nameLength),
        give: cutTask(give, culture),
        take: take && cutTask(take, culture),
      };
    }
    case 'reminder.due':
      return {
        ...about,
        ...(about.member ? { member: cut(about.member, nameLength) } : {}),
        tasks: about.tasks.map(({ until, ...task }) => ({ ...cutTask(task, culture), until })),
      };
    case 'membership.ended':
    case 'guardianship.ended':
    case 'member.came-of-age':
      return { ...about, member: about.member === null ? null : cut(about.member, nameLength) };
  }
}

/** The weekday of `day` in `locale`, such as “Tuesday”. */
const weekdayOf = (day: Temporal.PlainDate, locale: string) =>
  new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
    Date.UTC(day.year, day.month - 1, day.day),
  );

/** The day `day` in `locale`, such as “Tuesday, 13 October”. */
const dayName = (day: Temporal.PlainDate, locale: string) =>
  dateText(
    new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }),
    Date.UTC(day.year, day.month - 1, day.day),
  );

/** The time of `at` in `timeZone`, in `locale`, such as “18:00”. */
const timeName = (at: Temporal.Instant, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone }).format(
    at.epochMilliseconds,
  );

/** The day and time of `at` in `timeZone`, in `locale`, such as “Tuesday, 13 October at 18:00”. */
const dayAndTime = (at: Temporal.Instant, timeZone: string, locale: string) =>
  dateText(
    new Intl.DateTimeFormat(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
      timeZone,
    }),
    at.epochMilliseconds,
  );

/**
 * A task at set times with its window, in the household's `timeZone`, for an account of `culture`:
 * a line of an e-mail (ADR-0014 §5, clarification), with the name of whose it is if not the
 * reader's own (§2, clarification), its names cut. A window within one day names that day once.
 */
export function taskWindow(
  { start, end, member, ...task }: ReminderWindow,
  { timeZone, culture }: { timeZone: string; culture: string },
) {
  const say = sayIn(culture);
  const named = { task: cut(nameIn(culture)(task), nameLength) };
  const whose = member === undefined ? null : { member: cut(member, nameLength) };
  const day = start.toZonedDateTimeISO(timeZone).toPlainDate();
  if (day.equals(end.toZonedDateTimeISO(timeZone).toPlainDate())) {
    const said = {
      ...named,
      day: dayName(day, culture),
      from: timeName(start, timeZone, culture),
      to: timeName(end, timeZone, culture),
    };
    return whose
      ? m['email.morning.task-of-in-day']({ ...said, ...whose }, say)
      : m['email.same-day.task-in-day'](said, say);
  }
  const said = {
    ...named,
    from: dayAndTime(start, timeZone, culture),
    to: dayAndTime(end, timeZone, culture),
  };
  return whose
    ? m['email.morning.task-of']({ ...said, ...whose }, say)
    : m['email.same-day.task'](said, say);
}

/**
 * The summaries of a member's weeks in an e-mail from `household`, its name cut already (ADR-0014
 * §2, clarification): for each, the week and a line for each task, with its window if it is at set
 * times and otherwise its day, if it belongs to one or is due from it on. Names are cut.
 */
export function weekSummaries(
  summaries: readonly WeekSummary[],
  household: string,
  written: { timeZone: string; culture: string },
): Block[] {
  const { culture } = written;
  const say = sayIn(culture);
  const line = ({ task, start, end, day, dueFrom }: SummarisedTask) => {
    if (start) return taskWindow({ ...task, start, end }, written);
    const named = { task: cut(nameIn(culture)(task), nameLength) };
    if (dueFrom) {
      return m['email.summary.due-from']({ ...named, day: dayName(dueFrom, culture) }, say);
    }
    return day
      ? m['email.summary.day']({ ...named, day: dayName(day, culture) }, say)
      : m['email.summary.any-day'](named, say);
  };
  return summaries.flatMap(({ week: { first, last }, tasks }) => [
    m['email.summary.intro']({ household, days: daysOf(first, last, culture) }, say),
    { list: tasks.map(line) },
  ]);
}
