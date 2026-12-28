import { householdBalances, type BalanceChange } from '@householdr/application';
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
  const shown = <T extends { history: BalanceChange[] }>({ history, ...balance }: T) => ({
    ...balance,
    history: history.map((entry) => {
      if (entry.kind === 'correction') return { ...entry, day: entry.day.toString() };
      const { kind, start, end, change } = entry;
      return {
        kind,
        start: start.toString(),
        last: end.subtract({ days: 1 }).toString(),
        change,
      };
    }),
  });
  return {
    rebalance: result.rebalance,
    members: result.members.map(shown),
    former: result.former.map(shown),
    // Said while it is so: not with balances from before the rule, or a correction (ADR-0040 §2).
    comeToZero: locals.flags['owed-by-done'] && result.comeToZero,
    mayCorrect: result.mayCorrect,
    you: context.member.id,
    // Right after a head deleted a former member's profile, whose page leads back here.
    deleted: url.searchParams.has('deleted'),
    // Right after a head corrected a balance, whose page leads back here.
    corrected: url.searchParams.has('corrected'),
  };
}) satisfies PageServerLoad;
