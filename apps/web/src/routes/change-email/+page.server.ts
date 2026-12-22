import { confirmEmailChange, emailChangeAddress } from '@householdr/auth';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { emailChangeCookie } from '#lib/server/email-change-link.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists only while its release flag is on (CODE-20). */
function needsFlag(locals: App.Locals) {
  if (!locals.flags['email-change']) error(404);
}

// The new address the link confirms, if it still works. Opening the link changes nothing: a button
// does, so a mail scanner that opens it can't.
export const load: PageServerLoad = async ({ locals, cookies }) => {
  needsFlag(locals);
  return {
    address: await emailChangeAddress(await authContext(), cookies.get(emailChangeCookie.name)),
  };
};

export const actions = {
  // Makes the link's address the account's, once (ADR-0010 §1, §2).
  default: async ({ locals, cookies }) => {
    needsFlag(locals);
    const result = await confirmEmailChange(
      await authContext(),
      cookies.get(emailChangeCookie.name),
    );
    cookies.delete(emailChangeCookie.name, emailChangeCookie.options);
    if (result.ok) return { changed: result.email };
    return fail(400, { error: result.error });
  },
} satisfies Actions;
