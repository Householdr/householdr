import { accountDetailsOf, changeAccountName } from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The account's own page (ADR-0012 §6), for whoever is signed in. It exists only while its release
 * flag is on (CODE-20).
 */
async function accountContext(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['account-page']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db } = await authContext();
  return { db, account: locals.session.accountId };
}

export const load = (async ({ locals }) => {
  const result = await accountDetailsOf(await accountContext(locals));
  if (!result.ok) error(403);
  return { details: result.details };
}) satisfies PageServerLoad;

export const actions = {
  // Corrects the name from the version the form was loaded with (ADR-0019 §5).
  name: async ({ locals, request }) => {
    const context = await accountContext(locals);
    const form = await request.formData();
    const name = form.get('name');
    const values = {
      name: typeof name === 'string' ? name : '',
      version: Number(form.get('version')),
    };
    const result = await changeAccountName(context, values);
    if (result.ok) return { saved: true };
    if (result.error === 'not-allowed') error(403);
    // What was typed stays in the form (UI-10).
    if (result.error === 'invalid') return fail(400, { values, invalid: true });
    // The name typed stays, at the current version, so saving again keeps it (ADR-0019 §5).
    return fail(409, {
      values: { ...values, version: result.current.version },
      conflict: result.current.name,
    });
  },
} satisfies Actions;
