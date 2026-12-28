import {
  devicePushEndpoints,
  mayTakeOver,
  notificationPreferencesOf,
} from '@householdr/application';
import { notificationCategories } from '@householdr/domain';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { sharesDevice } from '#lib/server/children-on-device.js';
import { formValues, offeredNow, savePreferences } from '#lib/server/notification-form.js';
import { pushPublicKey } from '#lib/server/push.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The account's own notification settings (ADR-0014 §3, clarification), for whoever is signed in.
 */
async function accountContext(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db, clock } = await authContext();
  return { db, clock, account: locals.session.accountId, session: locals.session.id };
}

export const load = (async ({ cookies, locals }) => {
  const context = await accountContext(locals);
  const result = await notificationPreferencesOf(context);
  // Whether this device has push on: the key to subscribe with, and what this session holds
  // (ADR-0014 §7, clarification). An instance without a key offers none.
  const publicKey = pushPublicKey();
  const device = publicKey ? await devicePushEndpoints(context) : null;
  return {
    // A child's managed account chooses only push on its device: a guardian chooses the rest (§3).
    preferences: result.ok ? formValues(result.preferences) : null,
    // Someone who turned 18 first gives the account an address of their own (ADR-0010 §7).
    needsAddress: !result.ok && (await mayTakeOver(context, context.account)) === 'adult',
    offered: offeredNow(locals, notificationCategories),
    // Push reaches one child at a time on a device several use (ADR-0010 §7, clarification).
    shares: await sharesDevice({ cookies, locals }),
    offersSummary: locals.flags['week-summary'],
    push: publicKey && device?.ok ? { publicKey, endpoints: device.endpoints } : null,
  };
}) satisfies PageServerLoad;

export const actions = {
  save: async ({ locals, request }) =>
    savePreferences(await accountContext(locals), await request.formData()),
} satisfies Actions;
