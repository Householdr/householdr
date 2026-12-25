import {
  accountHouseholdList,
  closedHouseholdsOf,
  ownHouseholdToCreate,
} from '@householdr/application';
import { redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { mayChangeChild } from '#lib/server/children-on-device.js';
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
  const starting = await ownHouseholdToCreate({ ...context, account: accountId });
  return {
    households,
    // Not for a child, whose page to start one says no (ADR-0010 §1, clarification).
    mayStart: starting.ok || starting.error !== 'not-allowed',
    restorable: restorable.map(({ id, name, deletedOn }) => ({
      ...{ id, name },
      deletedOn: deletedOn.toString(),
    })),
    left,
    closed,
    // Whether another child may go on here, on a device several use (ADR-0010 §7).
    mayChangeChild: await mayChangeChild(locals),
  };
}) satisfies PageServerLoad;
