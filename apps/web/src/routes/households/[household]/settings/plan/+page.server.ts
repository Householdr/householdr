import { changePlanSettings, planSettings, type ChangeType } from '@householdr/application';
import { error, fail } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the member opening the page, which exists only behind its release flag
 * (CODE-20); the guard has checked that they are a member (ADR-0017 §2).
 */
async function planSettingsContext(locals: App.Locals) {
  if (!locals.membership || !locals.flags['plan-settings']) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** How the household's weeks are planned, for a head to change (ADR-0006 §1, §2, ADR-0002 §3). */
export const load = (async ({ locals }) => {
  const result = await planSettings(await planSettingsContext(locals));
  if (!result.ok) error(403);
  const { settings, oddWeek } = result;
  return {
    settings,
    oddWeek: oddWeek && {
      start: oddWeek.start.toString(),
      last: oddWeek.end.subtract({ days: 1 }).toString(),
      end: oddWeek.end.toString(),
      days: oddWeek.start.until(oddWeek.end).days,
      fixed: oddWeek.fixed,
    },
    // Publishing a week of another length fixes the start day (ADR-0006 §1, clarification).
    live: ['household', 'plan'] satisfies ChangeType[],
  };
}) satisfies PageServerLoad;

/** A field as it was sent, or undefined for one the form doesn't have. */
const sent = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : undefined);
const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));

export const actions = {
  // Saves them from the version the form was loaded with (ADR-0019 §5).
  save: async ({ locals, request }) => {
    const context = await planSettingsContext(locals);
    const form = await request.formData();
    const values = {
      weekStart: sent(form.get('weekStart')),
      draft: sent(form.get('draft')) ?? '',
      publish: sent(form.get('publish')),
      rebalance: sent(form.get('rebalance')),
      version: Number(form.get('version')),
    };
    const result = await changePlanSettings(context, {
      ...values,
      weekStart: number(values.weekStart),
      draft: number(values.draft),
      publish: number(values.publish),
    });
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
} satisfies Actions;
