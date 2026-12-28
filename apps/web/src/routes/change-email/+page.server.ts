import { accountAddress, confirmEmailChange, emailChangeAddress, takeOver } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { emailChangeCookie } from '#lib/server/email-change-link.js';
import { reportContact } from '#lib/server/report-contact.js';
import { resetCookie } from '#lib/server/reset-link.js';
import { takesOver } from '#lib/server/take-over.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The session of the account confirming. Only the account the link was made for, signed in, confirms
 * it (ADR-0017 §2): the guard sends someone signed out to sign in, and another account signed in
 * gets a page that says the link isn't its.
 */
function confirmingSession(locals: App.Locals) {
  if (!locals.session) error(401);
  return locals.session;
}

// The new address the link confirms, if it still works and is this account's: a managed account's
// child takes the account over with it (ADR-0010 §7). Opening the link changes nothing: a button
// does, so a mail scanner that opens it can't.
export const load: PageServerLoad = async ({ locals, cookies }) => {
  const session = confirmingSession(locals);
  const context = await authContext();
  const link = await emailChangeAddress(context, session, cookies.get(emailChangeCookie.name));
  const managed = (await accountAddress(context, session)) === null;
  const takingOver = managed ? await takesOver(locals, context, session) : null;
  const works = link.ok && (!managed || takingOver !== null);
  return {
    managed,
    // Nobody guards someone who turned 18.
    guarded: takingOver === 'child',
    address: works ? link.email : null,
    // The instance's terms, which a child who takes the account over accepts (§1, clarification).
    terms: (managed && context.terms?.url) || null,
    // Whom a child writes to if it worries them (ADR-0043 §1).
    contact: reportContact(),
    otherAccount: !link.ok && link.error === 'other-account',
  };
};

export const actions = {
  // Makes the link's address the account's, once (ADR-0010 §1, §2). For a child who takes the account
  // over, that starts the 7 days (ADR-0043 §1). Someone who turned 18 is signed out everywhere, and
  // goes on to choose how they sign in (ADR-0010 §7, §8).
  default: async ({ locals, request, cookies }) => {
    const session = confirmingSession(locals);
    const context = await authContext();
    const token = cookies.get(emailChangeCookie.name);
    if (await takesOver(locals, context, session)) {
      const terms = (await request.formData()).get('terms') === 'on';
      const taken = await takeOver(context, session, token, { terms });
      // The link still works, once the box is ticked.
      if (!taken.ok && taken.error === 'terms') return fail(400, { error: taken.error });
      cookies.delete(emailChangeCookie.name, emailChangeCookie.options);
      if (!taken.ok) return fail(400, { error: taken.error });
      if ('day' in taken) return { started: taken.day };
      cookies.set(resetCookie.name, taken.token, resetCookie.options);
      redirect(303, '/reset-password');
    }
    const result = await confirmEmailChange(context, session, token);
    cookies.delete(emailChangeCookie.name, emailChangeCookie.options);
    if (result.ok) return { changed: result.email };
    return fail(400, { error: result.error });
  },
} satisfies Actions;
