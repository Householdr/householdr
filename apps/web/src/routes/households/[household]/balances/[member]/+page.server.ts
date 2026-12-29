import { balanceToCorrect, correctBalance } from '@householdr/application';
import { correctionReasons, maxCorrection } from '@householdr/domain';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad, RouteParams } from './$types';

/**
 * The household's context for a head correcting a balance; the guard has checked that they are one
 * of its members (ADR-0017 §2).
 */
async function correctingContext(locals: App.Locals) {
  if (!locals.membership) error(404);
  const { db, clock } = await authContext();
  return { db, clock, ...locals.membership };
}

/** The member's balance, for a head to correct (ADR-0002 §7). */
export const load = (async ({ locals, params }) => {
  const context = await correctingContext(locals);
  const result = await balanceToCorrect(context, params);
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { id, name, balance } = result;
  const own = id === context.member.id;
  return { name, own, balance, reasons: correctionReasons, max: maxCorrection };
}) satisfies PageServerLoad;

const text = (value: FormDataEntryValue | null) => (typeof value === 'string' ? value : '');

/** The form as it was filled in, which every answer gives back (UI-10). */
const entered = (form: FormData) => ({
  direction: text(form.get('direction')),
  points: text(form.get('points')).trim(),
  reason: text(form.get('reason')),
});

/** Checks what was filled in, or posts it if `confirmed` holds an earlier check. */
async function correct(
  { locals, params, form }: { locals: App.Locals; params: RouteParams; form: FormData },
  confirmed: { id?: string; before?: number } = {},
) {
  const values = entered(form);
  const result = await correctBalance(await correctingContext(locals), {
    member: params.member,
    ...values,
    // Nothing filled in is no number.
    points: values.points === '' ? Number.NaN : Number(values.points),
    ...confirmed,
  });
  if (result.ok) {
    if (result.posted) redirect(303, `/households/${params.household}/balances?corrected`);
    return { values, check: result.check, changed: result.changed };
  }
  if (result.error === 'not-found') error(404);
  if (result.error === 'not-allowed') error(403);
  return fail(400, { values, invalid: result.fields });
}

export const actions = {
  // Says what the correction makes of the balance, and posts nothing.
  check: async ({ locals, params, request }) =>
    correct({ locals, params, form: await request.formData() }),

  // Posts it, unless the balance changed since the check, which is then shown again.
  confirm: async ({ locals, params, request }) => {
    const form = await request.formData();
    const id = text(form.get('id'));
    return correct({ locals, params, form }, { id, before: Number(form.get('before')) });
  },

  // Back to the form as it was filled in.
  change: async ({ request }) => ({ values: entered(await request.formData()) }),
} satisfies Actions;
