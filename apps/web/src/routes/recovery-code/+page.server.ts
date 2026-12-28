import { recoverWithCode } from '@householdr/auth';
import { fail, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { authContext } from '#lib/server/auth.js';
import { resetCookie } from '#lib/server/reset-link.js';
import type { Actions } from './$types';

export const actions = {
  // Gets back in with the e-mail address and a recovery code (ADR-0030 §1): the page of a reset
  // link then sets the new password or passkey.
  default: async ({ request, cookies, getClientAddress, url }) => {
    const form = await request.formData();
    const email = form.get('email');
    const context = await authContext();
    const result = await recoverWithCode(
      context,
      { email, code: form.get('code') },
      { address: getClientAddress(), userAgent: request.headers.get('user-agent') },
    );
    if (result.ok) {
      cookies.set(resetCookie.name, result.token, resetCookie.options);
      redirect(303, onTheWayBack('/reset-password', url));
    }
    // Only after a right code (ADR-0018 §8, clarifications).
    if (result.error === 'suspended') redirect(303, '/suspended');
    // The code never comes back into the page (ADR-0011 §6, clarification).
    const typed = { email: typeof email === 'string' ? email : '' };
    if (result.error === 'wait') {
      const seconds = Math.ceil(result.until.since(context.clock.now()).total('seconds'));
      return fail(429, { ...typed, error: result.error, seconds });
    }
    return fail(400, { ...typed, error: result.error });
  },
} satisfies Actions;
