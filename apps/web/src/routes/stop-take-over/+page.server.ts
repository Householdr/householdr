import { stopLinkWorks, stopTakeOverByLink } from '@householdr/auth';
import { fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { reportContact } from '#lib/server/report-contact.js';
import { stopTakeOverCookie } from '#lib/server/stop-take-over-link.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * What the button does, or that the link no longer works; opening it changes nothing. Behind no flag,
 * as what it stops isn't either.
 */
export const load: PageServerLoad = async ({ cookies }) => ({
  works: await stopLinkWorks(await authContext(), cookies.get(stopTakeOverCookie.name)),
  // Whom to write to if it worries them (ADR-0043 §1).
  contact: reportContact(),
});

export const actions = {
  // Stops it for whoever reads the new address, without signing in (ADR-0043 §2).
  default: async ({ cookies }) => {
    const token = cookies.get(stopTakeOverCookie.name);
    const stopped = await stopTakeOverByLink(await authContext(), token);
    cookies.delete(stopTakeOverCookie.name, stopTakeOverCookie.options);
    if (stopped) return { done: true };
    return fail(410, { gone: true });
  },
} satisfies Actions;
