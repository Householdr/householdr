import { offeredLanguages } from '@householdr/application';
import { signUpLinkAddress } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { chosenLanguage } from '#lib/server/language.js';
import { privacyPolicy } from '#lib/server/privacy-policy.js';
import { signUpCookie } from '#lib/server/sign-up-link.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, cookies }) => {
  // The page exists only while its release flag is on (CODE-20).
  if (!locals.flags.onboarding) error(404);
  const context = await authContext();
  const email = await signUpLinkAddress(context, cookies.get(signUpCookie.name));
  // Once they have their account, there is nothing left here, such as after loading the page with
  // their recovery codes again: the start page leads on.
  if (!email && locals.session) redirect(303, '/');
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
  };
};
