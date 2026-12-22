import { confirmEmailChange, emailChangeAddress } from '@householdr/auth';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { emailChangeCookie } from '#lib/server/email-change-link.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The session of the account confirming, while the page's release flag is on (CODE-20). Only the
 * account the link was made for, signed in, confirms it (ADR-0017 §2): the guard sends someone
 * signed out to sign in, and another account signed in gets a page that says the link isn't its.
 */
function confirmingSession(locals: App.Locals) {
  if (!locals.flags['email-change']) error(404);
  if (!locals.session) error(401);
  return locals.session;
}

// The new address the link confirms, if it still works and is this account's. Opening the link
// changes nothing: a button does, so a mail scanner that opens it can't.
export const load: PageServerLoad = async ({ locals, cookies }) => {
  const session = confirmingSession(locals);
  const link = await emailChangeAddress(
    await authContext(),
    session,
    cookies.get(emailChangeCookie.name),
  );
  return {
    address: link.ok ? link.email : null,
    otherAccount: !link.ok && link.error === 'other-account',
  };
};

export const actions = {
  // Makes the link's address the account's, once (ADR-0010 §1, §2).
  default: async ({ locals, cookies }) => {
    const session = confirmingSession(locals);
    const result = await confirmEmailChange(
      await authContext(),
      session,
      cookies.get(emailChangeCookie.name),
    );
    cookies.delete(emailChangeCookie.name, emailChangeCookie.options);
    if (result.ok) return { changed: result.email };
    return fail(400, { error: result.error });
  },
} satisfies Actions;
