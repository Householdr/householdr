import { recoversPasskey, resetLink, setNewPassword } from '@householdr/auth';
import { fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { clientOf, keepBrowser } from '#lib/server/client.js';
import { resetCookie } from '#lib/server/reset-link.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * An account with two-factor on is asked for a code here too, as at sign-in, and one with a passkey
 * can register a new one with the same link instead (ADR-0010 §8).
 */
export const load: PageServerLoad = async ({ cookies }) => {
  // A link that no longer works says so before a new password is typed, and one that does says
  // which account it is for and whether a code is needed too.
  const context = await authContext();
  const token = cookies.get(resetCookie.name);
  const link = await resetLink(context, token);
  return {
    // The address of the account the link is for; null for a link that no longer works.
    account: link?.email ?? null,
    code: link?.code ?? false,
    // Whether using it undoes a recovery with a code (ADR-0030 §2).
    undoes: link?.undoes ?? false,
    passkey: await recoversPasskey(context, token),
  };
};

export const actions = {
  // Sets the new password with the link's token, and a code if two-factor is on (ADR-0010 §8).
  default: async ({ request, cookies, getClientAddress }) => {
    const form = await request.formData();
    const token = cookies.get(resetCookie.name);
    const context = await authContext();
    const client = clientOf({ request, cookies, getClientAddress });
    const result = await setNewPassword(
      context,
      { token, password: form.get('password'), code: form.get('code') },
      client,
    );
    if (result.ok || result.error === 'expired') {
      cookies.delete(resetCookie.name, resetCookie.options);
    }
    if (result.ok) keepBrowser(cookies, client);
    // The last recovery code was used, so ten new ones come first (ADR-0030 §1).
    if ('recoveryCodes' in result && result.recoveryCodes) {
      return { recoveryCodes: result.recoveryCodes, saved: result.ok };
    }
    if (result.ok) redirect(303, '/sign-in?password=changed');
    if (result.error === 'wait') {
      const seconds = result.until.since(context.clock.now()).total('seconds');
      return fail(429, { error: result.error, seconds: Math.ceil(seconds) });
    }
    // The password and the code never come back into the page (ADR-0011 §6, clarification).
    return fail(400, { error: result.error });
  },
} satisfies Actions;
