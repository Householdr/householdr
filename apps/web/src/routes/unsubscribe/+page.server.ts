import { unsubscribe, unsubscribeLinkWorks } from '@householdr/application';
import { fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { unsubscribeCookie } from '#lib/server/unsubscribe-link.js';
import type { Actions, PageServerLoad } from './$types';

/** What the button does, or that the link no longer works; opening it changes nothing. */
export const load: PageServerLoad = async ({ cookies }) => {
  const { db, clock } = await authContext();
  return { works: await unsubscribeLinkWorks({ db, clock }, cookies.get(unsubscribeCookie.name)) };
};

export const actions = {
  // Turns off every e-mail choice of the link's account, without signing in (ADR-0014 §6).
  default: async ({ cookies }) => {
    const { db, clock } = await authContext();
    const result = await unsubscribe({ db, clock }, cookies.get(unsubscribeCookie.name));
    cookies.delete(unsubscribeCookie.name, unsubscribeCookie.options);
    if (result.ok) return { done: true };
    return fail(410, { expired: true });
  },
} satisfies Actions;
