import { closedHouseholdOf, restoreHousehold } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while its flag is on (CODE-20), for whoever is signed in. */
async function restoringContext(locals: App.Locals) {
  if (!locals.flags['household-deletion']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  return { ...(await authContext()), account: locals.session.accountId };
}

/** A closed household, for a head who can restore it; not found for anyone else (ADR-0012 §6). */
export const load = (async ({ locals, params }) => {
  const household = await closedHouseholdOf(await restoringContext(locals), params.id);
  if (!household) error(404);
  const { name, deletedOn, mayRestore } = household;
  return {
    name,
    deletedOn: deletedOn.toString(),
    mayRestore,
    // What a head does waits after a recovery with a code (ADR-0030 §2).
    waitDays: mayRestore ? null : await recoveryWaitDays(locals),
  };
}) satisfies PageServerLoad;

export const actions = {
  default: async ({ locals, params }) => {
    const result = await restoreHousehold(await restoringContext(locals), params.id);
    if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
    redirect(303, `/households/${params.id}?restored`);
  },
} satisfies Actions;
