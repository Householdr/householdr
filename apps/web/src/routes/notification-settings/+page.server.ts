import {
  changeNotificationPreferences,
  devicePushEndpoints,
  isCategoryReleased,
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
 */
async function accountContext(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db, clock } = await authContext();
  return { db, clock, account: locals.session.accountId, session: locals.session.id };
}

/** Preferences as the form shows them: quiet hours as `HH:MM`, as a time field takes them. */
const formValues = ({
  channels,
  quietHours,
  emailFallback,
  weekSummarySince,
  version,
}: SavedPreferences) => ({
  'plan.published': channels['plan.published'],
  reminders: channels.reminders,
  'plan.changed': channels['plan.changed'],
  swaps: channels.swaps,
  'plan.drafted': channels['plan.drafted'],
  approvals: channels.approvals,
  head: channels.head,
  'came-of-age': channels['came-of-age'],
  quietStart: quietHours.start.toString({ smallestUnit: 'minute' }),
  quietEnd: quietHours.end.toString({ smallestUnit: 'minute' }),
  emailFallback,
  weekSummary: weekSummarySince !== null,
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
  // A category is offered while its notifications are released and not switched off; until then the
  // form keeps its choice as it is (CODE-20).
  const flags = { isOn: (flag: FlagKey) => locals.flags[flag] };
  return {
    preferences: formValues(result.preferences),
    offered: notificationCategories.filter((category) => isCategoryReleased(category, flags)),
    offersSummary: locals.flags['week-summary'] ?? false,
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
      approvals: text(form.get('approvals')),
      head: text(form.get('head')),
      'came-of-age': text(form.get('came-of-age')),
      quietStart: text(form.get('quietStart')),
      quietEnd: text(form.get('quietEnd')),
      // A ticked checkbox sends `on`; one left empty sends nothing.
      emailFallback: form.get('emailFallback') === 'on',
      weekSummary: form.get('weekSummary') === 'on',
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
