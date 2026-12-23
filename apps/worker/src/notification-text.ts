import type { NotificationAbout } from '@householdr/application';
import { m } from './lib/paraglide/messages.js';
import { baseLocale } from './lib/paraglide/runtime.js';

/** A culture's country, such as `BE` of `nl-BE`. */
const cultureCountry = /-([A-Z]{2})$/;

/**
 * The locale to write for an account of `culture` in. Until accounts choose their language,
 * everyone reads the base language, with their culture's conventions (ADR-0016 §1, ADR-0008 §6,
 * clarification).
 */
export function localeOf(culture: string) {
  const country = cultureCountry.exec(culture)?.[1];
  return country ? `${baseLocale}-${country}` : baseLocale;
}

/**
 * The days from `first` to `last` in `locale`, such as “12–18 October 2026”, as the app writes a
 * plan's week.
 */
const daysOf = (first: Temporal.PlainDate, last: Temporal.PlainDate, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).formatRange(
    Date.UTC(first.year, first.month - 1, first.day),
    Date.UTC(last.year, last.month - 1, last.day),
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
 * A notification's sentence, as its list says it, for an account of `culture` (ADR-0014 §6): what
 * a push says, and each line of a morning e-mail (§5, clarification). A former member who didn't
 * choose their name is “A former member” (ADR-0012 §6). A reminder names `most` tasks at most, and
 * says how many more there are.
 */
export function sentence(about: NotificationAbout, culture: string, most = Infinity) {
  const say = { locale: baseLocale };
  const days = ({ first, last }: { first: Temporal.PlainDate; last: Temporal.PlainDate }) =>
    daysOf(first, last, localeOf(culture));
  switch (about.kind) {
    case 'plan.drafted':
      return m['notifications.plan-drafted']({ days: days(about.week) }, say);
    case 'plan.published':
      return m['notifications.plan-published']({ days: days(about.week) }, say);
    case 'plan.changed':
      // It may count tasks of two weeks, so it names neither (§4, clarification).
      return m['notifications.plan-changed']({ count: about.count }, say);
    case 'swap.closed':
      // Never why, nor who (ADR-0018 §8).
      return m['notifications.swap-closed']({ give: about.give }, say);
    case 'swap.accepted':
    case 'swap.declined': {
      const member = about.member ?? m['activity.former-member']({}, say);
      const { give } = about;
      return about.kind === 'swap.accepted'
        ? m['notifications.swap-accepted']({ member, give }, say)
        : m['notifications.swap-declined']({ member, give }, say);
    }
    case 'swap.proposed': {
      const member = about.member ?? m['activity.former-member']({}, say);
      const { give, take } = about;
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
    case 'head.named':
      return m['notifications.head-named']({}, say);
    case 'reminder.due': {
      if (about.tasks.length === 0) return m['notifications.reminder-gone']({}, say);
      const locale = localeOf(culture);
      const tasks = about.tasks
        .slice(0, most)
        .map(({ name, until }) =>
          m['notifications.reminder-task']({ task: name, until: dayTime(until, locale) }, say),
        );
      const more = about.tasks.length - tasks.length;
      if (more > 0) tasks.push(m['notifications.reminder-more']({ count: more }, say));
      return m['notifications.reminder']({ tasks: listOf(tasks, locale) }, say);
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

/**
 * `about`, with the names of members and tasks in it cut as an e-mail shows them. Each kind is
 * named, so a new one doesn't compile until it says what of it to cut.
 */
export function cutNames(about: NotificationAbout): NotificationAbout {
  switch (about.kind) {
    case 'plan.drafted':
    case 'plan.published':
    case 'plan.changed':
    case 'head.named':
      return about;
    case 'swap.closed':
      return { ...about, give: cut(about.give, nameLength) };
    case 'swap.proposed':
    case 'swap.accepted':
    case 'swap.declined': {
      const { member, give, take } = about;
      return {
        ...about,
        member: member === null ? null : cut(member, nameLength),
        give: cut(give, nameLength),
        take: take === null ? null : cut(take, nameLength),
      };
    }
    case 'reminder.due':
      return {
        ...about,
        tasks: about.tasks.map((task) => ({ ...task, name: cut(task.name, nameLength) })),
      };
    case 'membership.ended':
      return { ...about, member: about.member === null ? null : cut(about.member, nameLength) };
  }
}

/** The day and time of `at` in `timeZone`, in `locale`, such as “Tuesday, 13 October at 18:00”. */
const dayAndTime = (at: Temporal.Instant, timeZone: string, locale: string) =>
  new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  }).format(at.epochMilliseconds);

/**
 * A task at set times with its window, in the household's `timeZone`, for an account of `culture`:
 * a line of an e-mail (ADR-0014 §5, clarification), its name cut.
 */
export function taskWindow(
  { name, start, end }: { name: string; start: Temporal.Instant; end: Temporal.Instant },
  { timeZone, culture }: { timeZone: string; culture: string },
) {
  const locale = localeOf(culture);
  return m['email.same-day.task'](
    {
      task: cut(name, nameLength),
      from: dayAndTime(start, timeZone, locale),
      to: dayAndTime(end, timeZone, locale),
    },
    { locale: baseLocale },
  );
}
