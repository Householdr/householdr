import { accountDetailsOf, changeCulture } from '@householdr/application';
import { partsOf } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { languageCookie, languageFrom } from '#lib/server/language.js';
import { ownAccount } from '#lib/server/own-account.js';
import type { Actions, PageServerLoad } from './$types';

/** The language and country of the account (ADR-0016 §2), behind its flag (CODE-20). */
function chooseCulture(locals: App.Locals) {
  if (!locals.flags['choose-language']) error(404);
  return ownAccount(locals);
}

export const load = (async ({ locals, url }) => {
  const result = await accountDetailsOf(await chooseCulture(locals));
  if (!result.ok) error(403);
  const { culture, version } = result.details;
  return { culture: partsOf(culture), version, saved: url.searchParams.has('saved') };
}) satisfies PageServerLoad;

/** A field as sent, if it was. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);

export const actions = {
  // Chooses them from the version the form was loaded with. Its page comes anew, in that language.
  default: async ({ cookies, locals, request }) => {
    const context = await chooseCulture(locals);
    const form = await request.formData();
    const language = sent(form.get('language'));
    const chosen = { language, country: sent(form.get('country')) };
    const result = await changeCulture(context, {
      ...chosen,
      version: Number(form.get('version')),
    });
    if (result.ok) {
      // This browser keeps it for after signing out.
      const kept = languageFrom(language);
      if (kept) cookies.set(languageCookie.name, kept, languageCookie.options);
      redirect(303, '/account/language?saved');
    }
    if (result.error === 'not-allowed') error(403);
    if (result.error === 'invalid') return fail(400, { ...chosen, now: null });
    // What they chose stays chosen, at the version the page loads now (ADR-0019 §5).
    return fail(409, { ...chosen, now: partsOf(result.current.culture) });
  },
} satisfies Actions;
