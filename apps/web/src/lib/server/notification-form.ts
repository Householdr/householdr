import {
  changeNotificationPreferences,
  isCategoryReleased,
  type NotificationCategory,
  type SavedPreferences,
} from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { flagsOf } from './flags-of.js';

// The form of notification preferences, on an account's own page and a guardian's for a child
// (ADR-0014 §3).

/** Preferences as the form shows them: times as `HH:MM`, as a time field takes them. */
export const formValues = ({
  channels,
  quietHours,
  overviewAt,
  emailFallback,
  weekSummarySince,
  version,
}: SavedPreferences) => ({
  'plan.published': channels['plan.published'],
  reminders: channels.reminders,
  'daily-overview': channels['daily-overview'],
  'plan.changed': channels['plan.changed'],
  swaps: channels.swaps,
  'plan.drafted': channels['plan.drafted'],
  approvals: channels.approvals,
  head: channels.head,
  'came-of-age': channels['came-of-age'],
  quietStart: quietHours.start.toString({ smallestUnit: 'minute' }),
  quietEnd: quietHours.end.toString({ smallestUnit: 'minute' }),
  overviewAt: overviewAt.toString({ smallestUnit: 'minute' }),
  emailFallback,
  weekSummary: weekSummarySince !== null,
  version,
});

/**
 * Which of `categories` are offered: while its notifications are released and not switched off. Until
 * then the form keeps a category's choice as it is (CODE-20).
 */
export const offeredNow = (locals: App.Locals, categories: readonly NotificationCategory[]) =>
  categories.filter((category) => isCategoryReleased(category, flagsOf(locals)));

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

/** Saves the form from the version it was loaded with (ADR-0019 §5), and what the page says then. */
export async function savePreferences(
  context: Parameters<typeof changeNotificationPreferences>[0],
  form: FormData,
) {
  const values = {
    'plan.published': text(form.get('plan.published')),
    reminders: text(form.get('reminders')),
    'daily-overview': text(form.get('daily-overview')),
    'plan.changed': text(form.get('plan.changed')),
    swaps: text(form.get('swaps')),
    'plan.drafted': text(form.get('plan.drafted')),
    approvals: text(form.get('approvals')),
    head: text(form.get('head')),
    'came-of-age': text(form.get('came-of-age')),
    quietStart: text(form.get('quietStart')),
    quietEnd: text(form.get('quietEnd')),
    overviewAt: text(form.get('overviewAt')),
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
}
