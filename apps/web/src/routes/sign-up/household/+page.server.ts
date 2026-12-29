import { offeredLanguages } from '@householdr/application';
import {
  createHouseholdWithPassword,
  householdTwoFactorSetup,
  signUpLinkAddress,
} from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { clientOf, startSession } from '#lib/server/client.js';
import { chosenLanguage } from '#lib/server/language.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { signUpCookie } from '#lib/server/sign-up-link.js';
import { qrCode } from '#lib/server/qr-code.js';
import type { Actions, PageServerLoad } from './$types';

/** The page exists only while its release flag is on (CODE-20). */
const needsFlag = (locals: App.Locals) => {
  if (!locals.flags.onboarding) error(404);
};

/** The app's setup as the page shows it, with what the form sends back. */
const shown = ({ uri, key, sealed }: { uri: string; key: string; sealed: string }) => ({
  ...{ qr: qrCode(uri), key, sealed },
});

export const load = (async ({ locals, cookies }) => {
  needsFlag(locals);
  const context = await authContext();
  const token = cookies.get(signUpCookie.name);
  const email = await signUpLinkAddress(context, token);
  // Once they have their account, there is nothing left here, such as after loading the page with
  // their recovery codes again: the start page leads on.
  if (!email && locals.session) redirect(303, '/');
  // A head needs two-factor with a password: without it, there is only the passkey (ADR-0010 §3).
  const setup = locals.flags['two-factor'] ? await householdTwoFactorSetup(context, token) : null;
  return {
    // The address the link confirmed; a link that no longer works says so before anything is
    // filled in (ADR-0010 §1, clarification).
    email,
    // The languages a household and its head can choose (ADR-0016 §1, §2).
    languages: offeredLanguages(),
    // The one they chose already, which the form starts with (ADR-0016 §2).
    chosenLanguage: chosenLanguage({ cookies, locals }) ?? null,
    // The instance's terms, if it has any, for the head to accept (ADR-0007 §2, clarification).
    terms: context.terms?.url ?? null,
    privacy: privacyPolicy(),
    // To set up the app of whoever chooses a password.
    setup: setup && shown(setup),
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Creates the household and its head's account with a password and two-factor, signed in (ADR-0007
  // §2, ADR-0010 §3). With a passkey it takes endpoints of their own. Neither the password nor the
  // code comes back into the page (ADR-0011 §6, clarification).
  create: async ({ locals, request, cookies, getClientAddress }) => {
    needsFlag(locals);
    if (!locals.flags['two-factor']) error(404);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      country: text(form.get('country')),
      timeZone: text(form.get('timeZone')),
      language: text(form.get('language')),
      weekStartDay: text(form.get('weekStartDay')),
      headName: text(form.get('headName')),
      headLanguage: text(form.get('headLanguage')),
      adult: form.has('adult'),
      terms: form.has('terms'),
    };
    const context = await authContext();
    const client = clientOf({ request, cookies, getClientAddress });
    const result = await createHouseholdWithPassword(
      context,
      cookies.get(signUpCookie.name),
      {
        ...{ ...values, weekStartDay: Number(values.weekStartDay) },
        ...{ password: form.get('password'), sealed: form.get('sealed'), code: form.get('code') },
      },
      client,
    );
    if (!result.ok) {
      // The page offers no password there, so nobody's form asks for one.
      if (result.error === 'not-offered') error(404);
      if (result.error !== 'invalid') {
        const nothing = { fields: [], password: undefined, code: undefined };
        const setup = result.error === 'wait' ? shown(result.setup) : null;
        const refused = { error: result.error, ...nothing, setup, values };
        return fail(result.error === 'wait' ? 429 : 410, { refused });
      }
      const { fields, password, code } = result;
      const refused = { error: result.error, fields, password, code, values };
      return fail(400, { refused: { ...refused, setup: shown(result.setup) } });
    }
    await startSession({ cookies, locals }, context, result.cookies, client);
    // Whoever this browser was signed in to is not whose codes the page that follows shows.
    locals.session = null;
    // The link is used up (ADR-0010 §1, clarification).
    cookies.delete(signUpCookie.name, signUpCookie.options);
    // The recovery codes show this once (ADR-0030 §1).
    return { recoveryCodes: result.recoveryCodes };
  },
} satisfies Actions;
