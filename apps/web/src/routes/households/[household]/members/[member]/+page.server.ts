import { childrenToSignIn, correctProfile, profileToCorrect } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { m } from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member correcting a profile; the guard has checked that they are
 * one of its members (ADR-0017 §2).
 */
async function correctingContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The profile as it stands, with what whoever opens it may correct (ADR-0012 §6). */
export const load = (async ({ locals, params }) => {
  const context = await correctingContext(locals);
  const result = await profileToCorrect(context, { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, profile, details, own, deletable } = result;
  // Whether a guardian can set up the child's own device from here (ADR-0010 §7).
  const { profiles, ofAge } =
    locals.flags['children-accounts'] && locals.session
      ? await childrenToSignIn(context, locals.session.accountId)
      : { profiles: [], ofAge: [] };
  const isThisChild = ({ member }: { member: string }) => member === params.member;
  const deviceToSetUp = profiles.some(isThisChild);
  // Or why not: from the consent age, nobody makes an account for them (§9).
  const hasConsentAge = ofAge.some(isThisChild);
  return { household, profile, details, own, deletable, deviceToSetUp, hasConsentAge };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Saves the corrections from the version the form was loaded with (ADR-0019 §5).
  default: async ({ locals, params, request }) => {
    const context = await correctingContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      role: text(form.get('role')),
      birthDate: text(form.get('birthDate')),
      // A ticked checkbox sends `on`; one left empty sends nothing.
      consent: form.get('consent') === 'on',
      version: Number(form.get('version')),
    };
    // The sentence the page showed beside the box, never words the browser sends (ADR-0010 §9).
    const consentText = { text: m['household.child-consent'](), language: getLocale() };
    const result = await correctProfile(
      { ...context, consentText },
      { member: params.member, ...values },
    );
    if (result.ok) return { saved: true };
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // What was entered stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, problems: result.problems });
    if (result.error === 'guarded') return fail(403, { values, guarded: true });
    // Their input stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      current: result.current,
    });
  },
} satisfies Actions;
