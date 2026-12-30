import {
  changeHouseholdSettings,
  helpImprove,
  helpsImprove,
  householdSettings,
  offeredLanguages,
  type ChangeType,
} from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import { flagsOf } from '#lib/server/flags-of.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening its settings; the guard has checked that they are
 * a member (ADR-0017 §2).
 */
async function settingsContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, flags: flagsOf(locals), ...locals.membership };
}

/** The household's settings, for a head to change (ADR-0007 §2). */
export const load = (async ({ locals }) => {
  const context = await settingsContext(locals);
  const result = await householdSettings(context);
  if (!result.ok) error(403);
  // Null while its release flag is off (ADR-0052 §7, CODE-20).
  const helps = locals.flags['operator-figures'] ? await helpsImprove(context) : null;
  // The languages a household can have (ADR-0016 §1, §2).
  return {
    settings: result.settings,
    languages: offeredLanguages(flagsOf(locals)),
    helpsImprove: helps?.ok ? helps.on : null,
    live: ['household'] satisfies ChangeType[],
  };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

export const actions = {
  // Saves the settings from the version the form was loaded with (ADR-0019 §5).
  save: async ({ locals, request }) => {
    const context = await settingsContext(locals);
    const form = await request.formData();
    const values = {
      name: text(form.get('name')),
      country: text(form.get('country')),
      timeZone: text(form.get('timeZone')),
      language: text(form.get('language')),
      version: Number(form.get('version')),
    };
    const result = await changeHouseholdSettings(context, values);
    if (result.ok) return { saved: true };
    if (result.error === 'not-allowed') error(403);
    // What was entered stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: result.fields });
    // Their input stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      conflict: { current: result.current, changedBy: result.changedBy },
    });
  },
  // Whether the household counts in the operator's figures (ADR-0052 §5).
  helpImprove: async ({ locals, request }) => {
    if (!locals.flags['operator-figures']) error(404);
    const context = await settingsContext(locals);
    const wanted = (await request.formData()).get('on');
    const on = wanted === 'yes' ? true : wanted === 'no' ? false : undefined;
    const result = await helpImprove(context, { on });
    if (!result.ok) error(result.error === 'not-allowed' ? 403 : 400);
    return { helping: on };
  },
} satisfies Actions;
