import { makesFirstWayIn, recoversPasskey, resetLink, setNewPassword } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { authContext } from '#lib/server/auth.js';
import { clientOf, keepBrowser } from '#lib/server/client.js';
import { resetCookie } from '#lib/server/reset-link.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The page exists only while its release flag is on (CODE-20). An account with two-factor on or a
 * passkey is asked for a code here too (ADR-0037 §1), whatever the flags of those: only they let an
 * account get one, and the code stays asked for once it has.
 */
function needsFlag(locals: App.Locals) {
  if (!locals.flags['password-reset']) error(404);
}

export const load: PageServerLoad = async ({ locals, cookies }) => {
  needsFlag(locals);
  // A link that no longer works says so before a new password is typed, and one that does says
  // which account it is for and which code is needed too.
  const context = await authContext();
  const token = cookies.get(resetCookie.name);
  const link = await resetLink(context, token);
  // The same link registers a new passkey, while passkeys are released (ADR-0010 §8, CODE-20).
  const passkeys = locals.flags['sign-in'] && locals.flags.passkeys;
  return {
    // The address of the account the link is for; null for a link that no longer works.
    account: link?.email ?? null,
    code: link?.code ?? null,
    // Whether using it undoes a recovery with a code (ADR-0030 §2).
    undoes: link?.undoes ?? false,
    // After a child took the account over, which leaves no way to sign in (ADR-0010 §7).
    first: await makesFirstWayIn(context, token),
    passkey: passkeys && (await recoversPasskey(context, token)),
  };
};

export const actions = {
  // Sets the new password with the link's token, and a code where it asks for one (ADR-0037 §1).
  default: async ({ locals, request, cookies, getClientAddress, url }) => {
    needsFlag(locals);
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
    if (result.ok) redirect(303, onTheWayBack('/sign-in?password=changed', url));
    if (result.error === 'wait') {
      const seconds = result.until.since(context.clock.now()).total('seconds');
      return fail(429, { error: result.error, seconds: Math.ceil(seconds) });
    }
    // The password and the code never come back into the page (ADR-0011 §6, clarification).
    return fail(400, { error: result.error });
  },
} satisfies Actions;
