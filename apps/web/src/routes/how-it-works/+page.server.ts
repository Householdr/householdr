import { accountHouseholdList } from '@householdr/application';
import { redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { pushPublicKey } from '#lib/server/push.js';
import type { PageServerLoad } from './$types';

/**
 * How the app works, right after someone creates their account and later from their household's page
 * (ADR-0007 §5). Children read a simpler version.
 */
export const load = (async ({ locals }) => {
  if (!locals.session) redirect(303, '/sign-in');
  const households = await accountHouseholdList(await authContext(), locals.session.accountId);
  return {
    child: households.some(({ role }) => role === 'child'),
    privacy: privacyPolicy(),
    push: pushPublicKey() !== null,
  };
}) satisfies PageServerLoad;
