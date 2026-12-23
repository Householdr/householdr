import {
  accountDetailsOf,
  askDataExport,
  changeAccountName,
  dataExportOf,
} from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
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
  const { db, clock, queue, counterKey } = await authContext();
  return { db, clock, queue, counterKey, account: locals.session.accountId };
}

/**
 * The same, with whether the sign-in is recent, which asking for a copy of the account's data and
 * downloading it need (ADR-0010 §6, clarification).
 */
async function exportContext(locals: App.Locals) {
  const context = await accountContext(locals);
  if (!locals.session) redirect(303, '/sign-in');
  return { ...context, recentSignIn: await signedInRecently(context, locals.session) };
}

export const load = (async ({ locals }) => {
  const context = await accountContext(locals);
  const result = await accountDetailsOf(context);
  if (!result.ok) error(403);
  if (!locals.flags['data-export']) return { details: result.details, dataExport: null };
  const found = await dataExportOf(await exportContext(locals));
  if (!found.ok) error(403);
  return {
    details: result.details,
    dataExport: { state: found.state, confirm: found.confirm },
  };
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
  // Asks for a copy of the account's data (ADR-0012 §6), which the page then shows is being made.
  export: async ({ locals }) => {
    const context = await exportContext(locals);
    if (!locals.flags['data-export']) error(404);
    const result = await askDataExport(context);
    if (!result.ok && result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6, clarification).
    if (!result.ok && result.error === 'not-recent') redirect(303, '/account');
    if (!result.ok && result.error === 'later') return fail(429, { exportLater: true });
    // Asked for, now or on another device a moment ago: the page shows that one.
    return { exportLater: false };
  },
} satisfies Actions;
