import {
  agreeToDeletion,
  cancelHouseholdDeletion,
  householdDeletionOf,
} from '@householdr/application';
import { error, fail, redirect } from '@sveltejs/kit';
import { signInContext } from '#lib/server/sign-in-context.js';
import type { Actions, PageServerLoad } from './$types';

/** Where deleting the household stands (ADR-0012 §6, clarification). */
export const load = (async ({ locals }) => {
  const result = await householdDeletionOf(await signInContext(locals));
  if (!result.ok) error(403);
  const { household, started, agreed, waitsFor, step, confirm } = result;
  return { household, started, agreed, waitsFor, step, confirm };
}) satisfies PageServerLoad;

export const actions = {
  // Starts or confirms it, as the page said; once every head agreed, the household is closed.
  agree: async ({ locals, params, request }) => {
    const context = await signInContext(locals);
    const result = await agreeToDeletion(context, { step: (await request.formData()).get('step') });
    if (result.ok && result.closed) redirect(303, '/?closed');
    if (result.ok) return { done: 'agreed' as const };
    if (result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    if (result.error === 'not-recent') redirect(303, `/households/${params.household}/delete`);
    return fail(result.error === 'invalid' ? 400 : 409, { changed: true });
  },
  // Any head cancels it, whoever started it.
  cancel: async ({ locals }) => {
    const result = await cancelHouseholdDeletion(await signInContext(locals));
    if (!result.ok) error(403);
    return { done: 'cancelled' as const };
  },
} satisfies Actions;
