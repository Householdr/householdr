import { householdNotifications, type FlagKey } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { PageServerLoad } from './$types';

/**
 * The member's own notifications from the household (ADR-0014 §7, clarification); the guard has
 * checked that they are one of its members (ADR-0017 §2). The page exists only while its release
 * flag is on, and shows the kinds released so far (CODE-20).
 */
export const load = (async ({ locals }) => {
  if (!locals.flags.notifications || !locals.membership) error(404);
  const { db, clock } = await authContext();
  const flags = { isOn: (flag: FlagKey) => locals.flags[flag] };
  const result = await householdNotifications({ db, clock, flags, ...locals.membership });
  if (!result.ok) error(403);
  return {
    household: result.household,
    // The day only, never the moment, as for the activity log (ADR-0018 §3).
    notifications: result.notifications.map(({ id, about, day, when }) => ({
      id,
      day: day.toString(),
      when,
      about:
        // Only those about a plan have its week.
        about.kind === 'membership.ended' || about.kind === 'head.named'
          ? about
          : {
              ...about,
              week: { first: about.week.first.toString(), last: about.week.last.toString() },
            },
    })),
  };
}) satisfies PageServerLoad;
