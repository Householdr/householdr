import { accountLabel } from '@householdr/auth';
import { redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { sharesDevice } from '#lib/server/children-on-device.js';
import { needsDeviceSignIn } from '#lib/server/device-sign-in.js';
import type { PageServerLoad } from './$types';

/**
 * What a device that was approved on another one shows first: the account it is signed in to
 * (ADR-0010 §4, clarification).
 */
export const load = (async ({ cookies, locals }) => {
  needsDeviceSignIn(locals);
  if (!locals.session) redirect(303, '/sign-in');
  return {
    account: await accountLabel(await authContext(), locals.session),
    // Whether other children can open the account here, where a passkey isn't advised (§7).
    shares: await sharesDevice({ cookies, locals }),
  };
}) satisfies PageServerLoad;
