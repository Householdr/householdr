import { error, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { languageCookie, languageFrom } from '#lib/server/language.js';
import type { RequestHandler } from './$types';

// Keeps the language chosen on the sign-in or sign-up page for this browser, and goes back there
// (ADR-0016 §2).
export const POST: RequestHandler = async ({ cookies, locals, request, url }) => {
  if (!locals.flags['choose-language']) error(404);
  const language = languageFrom((await request.formData()).get('language'));
  if (!language) error(400);
  cookies.set(languageCookie.name, language, languageCookie.options);
  // One of these two, whatever the address says.
  const page = url.searchParams.get('from') === 'sign-up' ? '/sign-up' : '/sign-in';
  redirect(303, onTheWayBack(page, url));
};
