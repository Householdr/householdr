import { householdBalances, type SettledWeek } from '@householdr/application';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { PageServerLoad } from './$types';

/**
 * Every member's balance and its history, for every member (ADR-0002 §6); the guard has checked
 * that the person is one (ADR-0017 §2).
 */
export const load = (async ({ locals, url }) => {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  const context = { db, clock, ...locals.membership };
  const result = await householdBalances(context);
  if (!result.ok) error(403);
  const shown = <T extends { history: SettledWeek[] }>({ history, ...balance }: T) => ({
    ...balance,
    history: history.map(({ start, end, change }) => ({
      start: start.toString(),
      last: end.subtract({ days: 1 }).toString(),
      change,
    })),
  });
  return {
    rebalance: result.rebalance,
    members: result.members.map(shown),
    // Whose profile a head may delete, behind its release flag (CODE-20).
    former: result.former.map(({ deletes, ...balance }) => ({
      ...shown(balance),
      deletes: locals.flags['profile-deletion'] ? deletes : null,
    })),
    you: context.member.id,
    // Right after a head deleted a former member's profile, whose page leads back here.
    deleted: url.searchParams.has('deleted'),
  };
}) satisfies PageServerLoad;
