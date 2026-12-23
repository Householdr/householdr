import { accountAddress } from '@householdr/auth';
import { redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import type { PageServerLoad } from './$types';

/**
 * What a device that was approved on another one shows first: the account it is signed in to
 * (ADR-0010 §4, clarification).
 */
export const load = (async ({ locals }) => {
  needsDeviceSignIn(locals);
  if (!locals.session) redirect(303, '/sign-in');
  return { email: await accountAddress(await authContext(), locals.session) };
}) satisfies PageServerLoad;
