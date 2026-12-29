import { householdNotifications, type NotificationAbout } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import type { PageServerLoad } from './$types';

/** What a notification is about as page data: days as `YYYY-MM-DD`, times of a day to the minute. */
function aboutData(about: NotificationAbout): NotificationAbout<string, string> {
  switch (about.kind) {
    case 'membership.ended':
    case 'guardianship.ended':
    case 'member.came-of-age':
    case 'head.named':
    case 'head.proposed':
    case 'deletion.started':
    case 'deletion.restored':
    case 'completion.waiting':
      return about;
    case 'daily.overview':
      return { ...about, later: about.later && { ...about.later, by: about.later.by.toString() } };
    case 'reminder.due':
      return {
        ...about,
        tasks: about.tasks.map(({ until, ...task }) => ({
          ...task,
          until: until.toString({ smallestUnit: 'minute' }),
        })),
      };
    default:
      return {
        ...about,
        week: { first: about.week.first.toString(), last: about.week.last.toString() },
      };
  }
}

/**
 * The member's own notifications from the household (ADR-0014 §7, clarification); the guard has
 * checked that they are one of its members (ADR-0017 §2). It shows the kinds released so far
 * (CODE-20).
 */
export const load = (async ({ locals }) => {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  const flags = flagsOf(locals);
  const result = await householdNotifications({ db, clock, flags, ...locals.membership });
  if (!result.ok) error(403);
  return {
    household: result.household,
    // The day only, never the moment, as for the activity log (ADR-0018 §3).
    notifications: result.notifications.map(({ id, about, day, when }) => ({
      id,
      day: day.toString(),
      when,
      about: aboutData(about),
    })),
  };
}) satisfies PageServerLoad;
