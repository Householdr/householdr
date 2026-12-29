import { calendarAddressOf, endCalendarAddress, makeCalendarAddress } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { ownAccount } from '#lib/server/own-account.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** Who is signed in, for the address of their own calendar, behind its flag (ADR-0041, CODE-20). */
function calendarContext(locals: App.Locals) {
  if (!locals.flags['calendar-address']) error(404);
  return ownAccount(locals);
}

export const load = (async ({ locals }) => {
  const context = await calendarContext(locals);
  const found = await calendarAddressOf(context, context.session);
  // A child has none.
  if (!found) error(404);
  return {
    calendar: { madeOn: found.madeOn?.toString() ?? null, confirm: found.confirm },
    waitDays: await recoveryWaitDays(locals),
  };
}) satisfies PageServerLoad;

export const actions = {
  // Makes an address, which the page shows this once (ADR-0041 §2).
  make: async ({ locals, url }) => {
    const context = await calendarContext(locals);
    const result = await makeCalendarAddress(context, context.session);
    if (result.ok) return { address: new URL(`/calendar/${result.token}.ics`, url.origin).href };
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'later') return fail(429, { later: true });
    // An old sign-in, or a wait after a recovery: the page says which (ADR-0030 §2).
    redirect(303, '/account/calendar');
  },
  end: async ({ locals }) => {
    const context = await calendarContext(locals);
    await endCalendarAddress(context, context.session);
    return { ended: true };
  },
} satisfies Actions;
