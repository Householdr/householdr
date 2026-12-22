import { calendarDays } from '#lib/intl.js';
import { m } from '#lib/paraglide/messages.js';
import { pastDayWords, type PastDayWords } from '#lib/past-day.js';
import type { NotificationAbout, PastDay } from '@householdr/application';

/**
 * A notification as page data: the day it came, how long ago that was, and what it is about, with
 * days as `YYYY-MM-DD`.
 */
export interface NotificationData {
  id: string;
  day: string;
  when: PastDay;
  about: NotificationAbout<string>;
}

/**
 * A notification in words: what happened, on which day, and the page it leads to, where it can be
 * acted on: the plan, or the household's page for one about its membership or its heads, where
 * its members are, and a named head is asked whether they take it on.
 */
export interface ShownNotification {
  id: string;
  said: string;
  day: PastDayWords;
  leadsTo: 'plan' | 'household';
}

/**
 * What the notifications page needs besides its data (CODE-9): each notification written in the
 * reader's language when it is shown, never stored as text (ADR-0014 §6, §7, clarification), with
 * the plan's week as its days, a former member who didn't choose their name as “A former member”
 * (ADR-0012 §6), and the day it came said vaguely, never its time (ADR-0008 §6, clarification;
 * ADR-0018 §3).
 */
export function useNotifications(
  data: () => { locale: string; notifications: NotificationData[] },
) {
  const said = (about: NotificationAbout<string>, locale: string) => {
    switch (about.kind) {
      case 'plan.drafted':
        return m['notifications.plan-drafted']({
          days: calendarDays(about.week.first, about.week.last, locale),
        });
      case 'plan.published':
        return m['notifications.plan-published']({
          days: calendarDays(about.week.first, about.week.last, locale),
        });
      case 'plan.changed':
        // It may count tasks of two weeks, so it names neither (ADR-0014 §4, clarification).
        return m['notifications.plan-changed']({ count: about.count });
      case 'swap.closed':
        // Never why, nor who (ADR-0018 §8).
        return m['notifications.swap-closed']({ give: about.give });
      case 'swap.accepted':
      case 'swap.declined': {
        const member = about.member ?? m['activity.former-member']();
        const { give } = about;
        return about.kind === 'swap.accepted'
          ? m['notifications.swap-accepted']({ member, give })
          : m['notifications.swap-declined']({ member, give });
      }
      case 'swap.proposed': {
        const member = about.member ?? m['activity.former-member']();
        const { give, take } = about;
        // A closed one says so, never why (ADR-0019 §6).
        if (!about.applies) return m['notifications.swap-proposed-void']({ member, give });
        return take === null
          ? m['notifications.swap-hand-off']({ member, give })
          : m['notifications.swap-trade']({ member, give, take });
      }
      case 'membership.ended':
        // Only that the membership ended, never how (ADR-0018 §2).
        return m['notifications.membership-ended']({
          member: about.member ?? m['activity.former-member'](),
        });
      case 'head.named':
        return m['notifications.head-named']();
    }
  };

  const notifications = $derived.by((): ShownNotification[] => {
    const { locale, notifications: list } = data();
    return list.map((notification) => ({
      id: notification.id,
      said: said(notification.about, locale),
      day: pastDayWords(notification.when, notification.day, locale),
      leadsTo: ['membership.ended', 'head.named'].includes(notification.about.kind)
        ? 'household'
        : 'plan',
    }));
  });

  return {
    get notifications() {
      return notifications;
    },
  };
}
