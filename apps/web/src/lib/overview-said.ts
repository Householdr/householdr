import { weekDay, weekdayOn } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import type { NotificationAbout } from '@householdr/application';

type Overview = Extract<NotificationAbout<string, string>, { kind: 'daily.overview' }>;

/**
 * What a daily overview says in the list: how many tasks its day has, and how many can wait and by
 * which day, or by which day the first of them is due if that differs (ADR-0046). The day it came is
 * next to it, so it says “that day”.
 */
export function overviewSaid({ count, later }: Omit<Overview, 'kind'>, locale: string) {
  if (!later) return m['notifications.daily-overview']({ count });
  const day = (later.near ? weekdayOn : weekDay)(later.by, locale);
  if (count === 0) {
    const alone = { count: later.count, day };
    return later.all
      ? m['notifications.daily-overview-by'](alone)
      : m['notifications.daily-overview-first-by'](alone);
  }
  const both = { count, later: later.count, day };
  return later.all
    ? m['notifications.daily-overview-and-by'](both)
    : m['notifications.daily-overview-and-first-by'](both);
}
