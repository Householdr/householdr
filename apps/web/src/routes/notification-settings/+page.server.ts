import {
  changeNotificationPreferences,
  devicePushEndpoints,
  isCategoryReleased,
  isReleased,
  notificationPreferencesOf,
  type FlagKey,
  type SavedPreferences,
} from '@householdr/application';
import { notificationCategories } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { pushPublicKey } from '#lib/server/push.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The account's own notification settings (ADR-0014 §3, clarification), for whoever is signed in.
 * The page exists only while its release flag is on (CODE-20).
 */
async function accountContext(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['notification-preferences']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db } = await authContext();
  return { db, account: locals.session.accountId, session: locals.session.id };
}

/** Preferences as the form shows them: quiet hours as `HH:MM`, as a time field takes them. */
const formValues = ({ channels, quietHours, emailFallback, version }: SavedPreferences) => ({
  'plan.published': channels['plan.published'],
  reminders: channels.reminders,
  'plan.changed': channels['plan.changed'],
  swaps: channels.swaps,
  'plan.drafted': channels['plan.drafted'],
  head: channels.head,
  quietStart: quietHours.start.toString({ smallestUnit: 'minute' }),
  quietEnd: quietHours.end.toString({ smallestUnit: 'minute' }),
  emailFallback,
  version,
});

export const load = (async ({ locals }) => {
  const context = await accountContext(locals);
  const result = await notificationPreferencesOf(context);
  if (!result.ok) error(403);
  // Whether this device has push on: the key to subscribe with, and what this session holds
  // (ADR-0014 §7, clarification). An instance without a key offers none.
  const publicKey = pushPublicKey();
  const device = publicKey ? await devicePushEndpoints(context) : null;
  // A category is offered once its notifications are released; until then the form keeps its
  // choice as it is (CODE-20).
  const flags = { isOn: (flag: FlagKey) => locals.flags[flag] };
  return {
    preferences: formValues(result.preferences),
    offered: notificationCategories.filter((category) => isCategoryReleased(category, flags)),
    // A fixed row of the catalogue is shown, on and locked, once its notifications are released
    // (ADR-0014 §3, clarification): that a member is no longer in the household.
    membershipEnded: isReleased('membership.ended', flags),
    push: publicKey && device?.ok ? { publicKey, endpoints: device.endpoints } : null,
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Saves the preferences from the version the form was loaded with (ADR-0019 §5).
  save: async ({ locals, request }) => {
    const context = await accountContext(locals);
    const form = await request.formData();
    const values = {
      'plan.published': text(form.get('plan.published')),
      reminders: text(form.get('reminders')),
      'plan.changed': text(form.get('plan.changed')),
      swaps: text(form.get('swaps')),
      'plan.drafted': text(form.get('plan.drafted')),
      head: text(form.get('head')),
      quietStart: text(form.get('quietStart')),
      quietEnd: text(form.get('quietEnd')),
      // A ticked checkbox sends `on`; one left empty sends nothing.
      emailFallback: form.get('emailFallback') === 'on',
      version: Number(form.get('version')),
    };
    const result = await changeNotificationPreferences(context, values);
    if (result.ok) return { saved: true };
    if (result.error === 'not-allowed') error(403);
    // What was chosen stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    // The choices stay, at the current version, so saving again keeps them (ADR-0019 §5).
    const current = formValues(result.current);
    return fail(409, { values: { ...values, version: current.version }, conflict: current });
  },
} satisfies Actions;
