import { error, redirect } from '@sveltejs/kit';
import { onTheWayBack } from '#lib/after-sign-in.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { languageCookie, languageFrom } from '#lib/server/language.js';
import { openPage } from '#lib/server/open-routes.js';
import type { RequestHandler } from './$types';

// Keeps the language chosen signed out for this browser, and goes back to the page it was
// chosen on (ADR-0016 §2).
export const POST: RequestHandler = async ({ cookies, locals, request, url }) => {
  if (!locals.flags['choose-language']) error(404);
  const language = languageFrom((await request.formData()).get('language'), flagsOf(locals));
  if (!language) error(400);
  cookies.set(languageCookie.name, language, languageCookie.options);
  redirect(303, onTheWayBack(openPage(url.searchParams.get('from')), url));
};
