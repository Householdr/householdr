import {
  createOwnHousehold,
  offeredLanguages,
  ownHouseholdToCreate,
  type OwnHouseholdField,
} from '@householdr/application';
import { offersTwoFactor } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import { chosenLanguage } from '#lib/server/language.js';
import { recoveryWaitDays } from '#lib/server/recovery-wait.js';
import type { Actions, PageServerLoad } from './$types';

/** The account signed in, which starts the household. */
async function ownContext(locals: App.Locals) {
  // The page exists only while its release flag is on (CODE-20).
  if (!locals.flags.onboarding) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db, clock, terms } = await authContext();
  return { db, clock, terms, account: locals.session.accountId, flags: flagsOf(locals) };
}

/**
 * Where someone with an account starts a household, also next to those they are in (ADR-0005 §1,
 * ADR-0018 §4), or what it waits for:
 * two factors (ADR-0010 §3), or the days after a recovery with a code (ADR-0030 §2).
 */
export const load = (async ({ cookies, locals }) => {
  const context = await ownContext(locals);
  const result = await ownHouseholdToCreate(context);
  if (!result.ok && result.error === 'not-allowed') error(403);
  return {
    form: result.ok
      ? {
          key: crypto.randomUUID(),
          name: result.name,
          terms: result.asksTerms ? (context.terms?.url ?? null) : null,
        }
      : null,
    // The languages a household can have (ADR-0016 §1, §2).
    languages: offeredLanguages(flagsOf(locals)),
    // The one they chose already, which the form starts with (ADR-0016 §2).
    chosenLanguage: chosenLanguage({ cookies, locals }) ?? null,
    waitDays: await recoveryWaitDays(locals),
    twoFactorOffered: locals.flags['two-factor'] && (await offersTwoFactor(await authContext())),
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Creates the household and goes on to its setup (ADR-0007 §2, clarification).
  default: async ({ locals, request }) => {
    const context = await ownContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      country: text(form.get('country')),
      timeZone: text(form.get('timeZone')),
      language: text(form.get('language')),
      weekStartDay: text(form.get('weekStartDay')),
      headName: text(form.get('headName')),
      adult: form.has('adult'),
      terms: form.has('terms'),
    };
    const input = { ...values, weekStartDay: Number(values.weekStartDay) };
    const result = await createOwnHousehold(context, text(form.get('key')), input);
    if (result.ok) redirect(303, `/households/${result.householdId}/setup`);
    // What was entered stays in the form (UI-10).
    if (result.error === 'invalid') {
      const invalid: OwnHouseholdField[] = result.fields;
      return fail(400, { values, invalid });
    }
    // It can't be started now any more: the page says why.
    redirect(303, '/households/new');
  },
} satisfies Actions;
