import { calendarDays, dayTime, listOf } from '#lib/intl.js';
import { overviewSaid } from '#lib/overview-said.js';
import { m } from '#lib/paraglide/messages.js';
import { pastDayWords, type PastDayWords } from '#lib/past-day.js';
import { nameOf } from '#lib/template-names.js';
import type { NotificationAbout, PastDay } from '@householdr/application';
import { leadsTo, type NotificationPage } from '@householdr/domain';

/**
 * A notification as page data: the day it came, how long ago that was, and what it is about, with
 * days as `YYYY-MM-DD` and times of a day as `YYYY-MM-DDTHH:MM`, in the household's time zone.
 */
export interface NotificationData {
  id: string;
  day: string;
  when: PastDay;
  about: NotificationAbout<string, string>;
}

/**
 * A notification in words: what happened, on which day, and the page it leads to, where it can be
 * acted on, as its push does (`leadsTo`).
 */
export interface ShownNotification {
  id: string;
  said: string;
  day: PastDayWords;
  leadsTo: NotificationPage;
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
  const said = ({ about, when }: Pick<NotificationData, 'about' | 'when'>, locale: string) => {
    const isToday = when === 'today';
    switch (about.kind) {
      case 'plan.drafted':
        return m['notifications.plan-drafted']({
          days: calendarDays(about.week.first, about.week.last, locale),
        });
      case 'plan.published':
        return (
          about.alone ? m['notifications.plan-published-alone'] : m['notifications.plan-published']
        )({ days: calendarDays(about.week.first, about.week.last, locale) });
      case 'plan.changed':
        // It may count tasks of two weeks, so it names neither (ADR-0014 §4, clarification).
        return m['notifications.plan-changed']({ count: about.count });
      case 'swap.closed':
        // Never why, nor who (ADR-0018 §8).
        return m['notifications.swap-closed']({ give: nameOf(about.give) });
      case 'swap.accepted':
      case 'swap.declined': {
        const member = about.member ?? m['activity.former-member']();
        const give = nameOf(about.give);
        return about.kind === 'swap.accepted'
          ? m['notifications.swap-accepted']({ member, give })
          : m['notifications.swap-declined']({ member, give });
      }
      case 'swap.proposed': {
        const member = about.member ?? m['activity.former-member']();
        const give = nameOf(about.give);
        const take = about.take && nameOf(about.take);
        // To someone without an account, whom the reader answers for (ADR-0047 §2).
        if (about.to !== undefined) {
          const to = about.to ?? m['activity.former-member']();
          if (about.answered)
            return m['notifications.swap-proposed-answered-to']({ member, to, give });
          if (!about.applies) return m['notifications.swap-proposed-void-to']({ member, to, give });
          return take === null
            ? m['notifications.swap-hand-off-to']({ member, to, give })
            : m['notifications.swap-trade-to']({ member, to, give, take });
        }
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
      case 'guardianship.ended':
        return about.member === null
          ? m['notifications.guardianship-ended-former']()
          : m['notifications.guardianship-ended']({ member: about.member });
      case 'member.came-of-age':
        return m['notifications.came-of-age']({
          member: about.member ?? m['activity.former-member'](),
        });
      case 'head.named':
        return m['notifications.head-named']();
      case 'head.proposed':
        return m['notifications.head-proposed']();
      case 'deletion.restored':
        return m['notifications.deletion-restored']();
      case 'deletion.started':
        return m['notifications.deletion-started']();
      case 'completion.waiting':
        return m['notifications.completion-waiting']();
      case 'daily.overview':
        return overviewSaid(about, { locale, isToday });
      case 'reminder.due': {
        // Their tasks were removed since.
        if (about.tasks.length === 0) return m['notifications.reminder-gone']();
        const tasks = about.tasks.map(({ until, ...task }) =>
          m['notifications.reminder-task']({
            task: nameOf(task),
            // A time of the household's own already, so no zone shifts it.
            until: dayTime(Date.parse(`${until}Z`), 'UTC', locale),
          }),
        );
        const named = listOf(tasks, locale);
        if (about.member === undefined) return m['notifications.reminder']({ tasks: named });
        // Whose they are, as it is someone else who has them (ADR-0014 §2, clarification).
        const member = about.member ?? m['activity.former-member']();
        return m['notifications.reminder-of']({ member, tasks: named });
      }
    }
  };

  const notifications = $derived.by((): ShownNotification[] => {
    const { locale, notifications: list } = data();
    return list.map((notification) => ({
      id: notification.id,
      said: said(notification, locale),
      day: pastDayWords(notification.when, notification.day, locale),
      leadsTo: leadsTo(notification.about.kind),
    }));
  });

  return {
    get notifications() {
      return notifications;
    },
  };
}
