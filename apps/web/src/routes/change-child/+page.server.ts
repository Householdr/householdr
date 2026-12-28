import { changeChild } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { childrenOnDevice } from '#lib/server/children-on-device.js';
import { browserOf } from '#lib/server/client.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists while signing in and children's accounts are released (CODE-20). */
function needsFlags({ flags }: App.Locals) {
  if (!flags['sign-in'] || !flags['children-accounts']) error(404);
}

/**
 * Where a child on a device that several use lets another use it (ADR-0010 §7, clarification). With
 * nobody signed in, the sign-in page shows the same names.
 */
export const load = (async ({ cookies, locals }) => {
  needsFlags(locals);
  if (!locals.session) redirect(303, '/sign-in');
  const { using, resting } = await childrenOnDevice({ cookies, locals });
  if (!using) error(404);
  return { using, resting };
}) satisfies PageServerLoad;

export const actions = {
  // A tap on a name: that child uses the device from now on, and the other rests.
  default: async ({ cookies, locals, request }) => {
    needsFlags(locals);
    const child = (await request.formData()).get('child');
    const result = await changeChild(await authContext(), browserOf({ cookies, locals }), {
      child,
    });
    if (!result.ok && result.error === 'not-allowed') error(403);
    if (!result.ok) {
      if (!locals.session) redirect(303, '/sign-in?child=gone');
      return fail(404, { gone: true });
    }
    for (const cookie of result.cookies) cookies.set(cookie.name, cookie.value, cookie.options);
    redirect(303, '/');
  },
} satisfies Actions;
