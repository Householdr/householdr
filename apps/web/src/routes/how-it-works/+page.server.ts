import { accountHouseholdList } from '@householdr/application';
import { accountAddress } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { pushPublicKey } from '#lib/server/push.js';
import type { PageServerLoad } from './$types';

/**
 * How the app works, right after someone creates their account and later from their household's page
 * (ADR-0007 §5), while its release flag is on (CODE-20). Children read a simpler version.
 */
export const load = (async ({ locals }) => {
  if (!locals.flags.walkthrough) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const context = await authContext();
  const households = await accountHouseholdList(context, locals.session.accountId);
  return {
    child: households.some(({ role }) => role === 'child'),
    // What a child reads about two homes, and about who manages their account (ADR-0010 §7, §9).
    homes: households.length,
    managed: (await accountAddress(context, locals.session)) === null,
    privacy: privacyPolicy(),
    push: pushPublicKey() !== null,
  };
}) satisfies PageServerLoad;
