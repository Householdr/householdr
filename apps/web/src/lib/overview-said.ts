import { weekDay, weekdayOn } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import type { NotificationAbout } from '@householdr/application';

type Overview = Extract<NotificationAbout<string, string>, { kind: 'daily.overview' }>;

/**
 * What a daily overview says in the list: how many tasks its day has, and how many can wait and by
 * which day, or by which day the first of them is due if that differs (ADR-0046). Its own day is
 * “today” only while it `isToday`, and “that day” later on, with the day it came next to it.
 */
export function overviewSaid(
  { count, later }: Omit<Overview, 'kind'>,
  { locale, isToday }: { locale: string; isToday: boolean },
) {
  if (!later) return m['notifications.daily-overview']({ count });
  const day = {
    today: () =>
      isToday ? m['notifications.end-of-today']() : m['notifications.end-of-that-day'](),
    weekday: () => weekdayOn(later.by, locale),
    date: () => weekDay(later.by, locale),
  }[later.said]();
  if (count === 0) {
    const alone = { count: later.count, day };
    return later.all
      ? m['notifications.daily-overview-by'](alone)
      : m['notifications.daily-overview-first-by'](alone);
  }
  const that = isToday ? m['notifications.today']() : m['notifications.that-day']();
  // Its own day is said once.
  const by = later.said === 'today' ? m['notifications.end-of-the-day']() : day;
  const both = { count, that, later: later.count, day: by };
  return later.all
    ? m['notifications.daily-overview-and-by'](both)
    : m['notifications.daily-overview-and-first-by'](both);
}
