import { memberToPropose, proposeHead } from '@householdr/application';
import { error, redirect } from '@sveltejs/kit';
import { signInContext } from '#lib/server/sign-in-context.js';
import type { Actions, PageServerLoad } from './$types';

/** The member a head is asked to confirm proposing as head (ADR-0010 §3, clarification). */
export const load = (async ({ locals, params }) => {
  const result = await memberToPropose(await signInContext(locals, 'head-proposals'), {
    member: params.member,
  });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, confirm } = result;
  return { household, name, confirm };
}) satisfies PageServerLoad;

export const actions = {
  // Asks the member, then shows the household, which lists them as asked (ADR-0010 §3).
  default: async ({ locals, params }) => {
    const result = await proposeHead(await signInContext(locals, 'head-proposals'), {
      member: params.member,
    });
    if (result.ok) redirect(303, `/households/${params.household}?proposed`);
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    redirect(303, `/households/${params.household}/members/${params.member}/propose`);
  },
} satisfies Actions;
