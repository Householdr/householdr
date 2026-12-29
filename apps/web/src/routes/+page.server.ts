import { accountHouseholdList, closedHouseholdsOf } from '@householdr/application';
import { redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { linksToStarting } from '#lib/server/starting-household.js';
import type { PageServerLoad } from './$types';

/**
 * Where a signed-in account starts: its household, or the list of them when it has several
 * (ADR-0005 §1) or can restore a closed one, which right after leaving or closing one says so
 * (ADR-0018 §2, ADR-0012 §6). The security page until onboarding's release flag is on (CODE-20).
 */
export const load = (async ({ locals, url }) => {
  if (!locals.flags.onboarding) redirect(303, '/security');
  if (!locals.session) redirect(303, '/sign-in');
  const { accountId } = locals.session;
  const context = await authContext();
  const households = await accountHouseholdList(context, accountId);
  // A closed household is only here, for the heads who can restore it (ADR-0012 §6).
  const restorable = await closedHouseholdsOf({ ...context, account: accountId });
  const left = url.searchParams.has('left');
  const closed = url.searchParams.has('closed');
  const [only] = households;
  // Only from here is a head in setup taken to where it resumes (ADR-0007 §2, clarification).
  if (only && households.length === 1 && restorable.length === 0 && !left && !closed) {
    redirect(303, `/households/${only.id}${only.settingUp ? '/setup' : ''}`);
  }
  return {
    households,
    mayStart: await linksToStarting(accountId),
    restorable: restorable.map(({ id, name, deletedOn }) => ({
      ...{ id, name },
      deletedOn: deletedOn.toString(),
    })),
    left,
    closed,
  };
}) satisfies PageServerLoad;
