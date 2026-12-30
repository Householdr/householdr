import {
  acceptInvitation,
  offeredLanguages,
  openInvitation,
  type OpenInvitation,
} from '@householdr/application';
import { joinWithPassword, offersTwoFactor, signUpLinkAddress } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { clientOf, startSession } from '#lib/server/client.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { invitationContext, invitationCookie } from '#lib/server/invitation-link.js';
import { chosenLanguage } from '#lib/server/language.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { signUpCookie } from '#lib/server/sign-up-link.js';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

/** The page exists only while onboarding's release flag is on (CODE-20). */
function needsFlag(locals: App.Locals) {
  if (!locals.flags.onboarding) error(404);
}

/**
 * The languages a new account can have, and the one it starts with: the one chosen on this browser, or
 * else the household's, or English while that isn't offered (ADR-0016 §1, §2).
 */
function languagesFor(
  invitation: OpenInvitation | null,
  event: Pick<RequestEvent, 'cookies' | 'locals'>,
) {
  const languages = offeredLanguages(flagsOf(event.locals));
  const starts = chosenLanguage(event) ?? invitation?.language;
  const language = languages.find((code) => code === starts) ?? 'en';
  return { languages, language };
}

/**
 * What the invitation in the cookie invites to, if it still works (ADR-0010 §5), and for someone
 * signed out who has confirmed their address with a sign-up link, what creating their account
 * asks (§1, clarification).
 */
export const load = (async ({ locals, cookies }) => {
  needsFlag(locals);
  const context = await invitationContext(locals);
  const link = cookies.get(invitationCookie.name);
  // Joining forgets the link: loading the page again after it leads on, to the start page.
  if (link === undefined && locals.session) redirect(303, '/');
  const found = await openInvitation(context, link);
  // A link that no longer works is forgotten.
  if (!found) cookies.delete(invitationCookie.name, invitationCookie.options);
  const invitation = found && { household: found.household, profile: found.profile };
  const signedIn = locals.session !== null;
  const email =
    invitation && !signedIn
      ? await signUpLinkAddress(context, cookies.get(signUpCookie.name))
      : null;
  return {
    invitation,
    signedIn,
    // The address the sign-up link confirmed, and the account's choices (ADR-0016 §2).
    signUp: email && {
      email,
      ...languagesFor(found, { cookies, locals }),
      terms: context.terms?.url ?? null,
      privacy: privacyPolicy(),
      // A head with a password can't do what heads do without it (ADR-0037 §1).
      twoFactorOffered: locals.flags['two-factor'] && (await offersTwoFactor(context)),
    },
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Creates an account with a password and joins with it, signed in (ADR-0010 §1, §5). With a passkey
  // it takes endpoints of their own. The password never comes back into the page (ADR-0011 §6,
  // clarification).
  create: async ({ locals, request, cookies, getClientAddress }) => {
    needsFlag(locals);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      language: text(form.get('language')),
      terms: form.has('terms'),
    };
    const context = await invitationContext(locals);
    const client = clientOf({ request, cookies, getClientAddress });
    const result = await joinWithPassword(
      context,
      cookies.get(signUpCookie.name),
      cookies.get(invitationCookie.name),
      { ...values, password: form.get('password') },
      client,
    );
    if (!result.ok) {
      const { fields, password } =
        result.error === 'invalid' ? result : { fields: [], password: undefined };
      const refused = { error: result.error, fields, password, values };
      const status = { invalid: 400, wait: 429, expired: 410, invitation: 410 }[result.error];
      return fail(status, { refused });
    }
    await startSession({ cookies, locals }, context, result.cookies, client);
    // Whoever this browser was signed in to is not who joined, as the page that follows would say.
    locals.session = null;
    // Both links are used up (ADR-0010 §1, §5).
    cookies.delete(signUpCookie.name, signUpCookie.options);
    cookies.delete(invitationCookie.name, invitationCookie.options);
    // The recovery codes show this once (ADR-0030 §1).
    return { joined: { household: result.householdId, recoveryCodes: result.recoveryCodes } };
  },
  // Joins the household as the profile the link is for (ADR-0010 §5).
  accept: async ({ locals, cookies }) => {
    needsFlag(locals);
    if (!locals.session) redirect(303, '/sign-in?next=invitation');
    const result = await acceptInvitation(
      await invitationContext(locals),
      locals.session.accountId,
      cookies.get(invitationCookie.name),
    );
    if (result.ok) {
      cookies.delete(invitationCookie.name, invitationCookie.options);
      redirect(303, `/households/${result.householdId}`);
    }
    // An expired link shows as such once the page loads again.
    return fail(result.error === 'expired' ? 410 : 409, { error: result.error });
  },
} satisfies Actions;
