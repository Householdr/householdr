import { leaveHousehold, leaveOptions } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { accessKeysFor } from '#lib/server/access-keys.js';
import { authContext } from '#lib/server/auth.js';
import { hasCalendar } from '#lib/server/has-calendar.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member leaving it; the guard has checked that they are one of
 * its members (ADR-0017 §2).
 */
async function householdContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock, queue } = await authContext();
  return { db, clock, queue, ...locals.membership };
}

/** What the member is asked before they leave, and the support line (ADR-0018 §2, §8). */
export const load = (async ({ locals }) => {
  const result = await leaveOptions(await householdContext(locals), getLocale());
  if (!result.ok) error(403);
  const { household, name, successors, expected, support } = result;
  const keys = await accessKeysFor(locals);
  return {
    household,
    name,
    successors,
    expected,
    support,
    // Both outlive the household (ADR-0041, ADR-0025).
    hasCalendar: await hasCalendar(locals),
    hasKeys: Boolean(keys?.length),
    hasConnections: Boolean(keys?.some(({ connection }) => connection)),
    waitDays: await recoveryWaitDays(locals),
  };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Leaves at once, then to the account's households, which say so (ADR-0018 §2).
  default: async ({ locals, params, request }) => {
    const context = await householdContext(locals);
    const form = await request.formData();
    const [shownAs, successor] = [sent(form.get('shownAs')), sent(form.get('successor'))];
    // What the page they sent said, not what holds now (ADR-0018 §2).
    const expected = sent(form.get('expected'));
    const result = await leaveHousehold(context, { shownAs, successor, expected });
    if (result.ok) redirect(303, '/?left');
    if (result.error === 'not-allowed') error(403);
    // After a recovery with a code, closing the household waits, and the page says so (ADR-0030 §2).
    if (result.error === 'recovery-wait') redirect(303, `/households/${params.household}/leave`);
    // The choices stay chosen (UI-10).
    return fail(result.error === 'invalid' ? 400 : 409, {
      problem: result.error,
      shownAs: shownAs ?? null,
      successor: successor ?? null,
    });
  },
} satisfies Actions;
