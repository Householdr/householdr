import { memberToPropose, proposeHead } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for the head proposing a member as head; the guard has checked that they are one of its members
 * (ADR-0017 §2), and this whether their sign-in is recent, which it needs (ADR-0010 §6). The page
 * exists only while its release flag is on (CODE-20).
 */
async function proposingContext(locals: App.Locals) {
  if (!locals.flags['head-proposals'] || !locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  return { db: context.db, clock: context.clock, ...locals.membership, recentSignIn };
}

/** The member a head is asked to confirm proposing as head (ADR-0010 §3, clarification). */
export const load = (async ({ locals, params }) => {
  const result = await memberToPropose(await proposingContext(locals), { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, confirm } = result;
  return { household, name, confirm };
}) satisfies PageServerLoad;

export const actions = {
  // Asks the member, then shows the household, which lists them as asked (ADR-0010 §3).
  default: async ({ locals, params }) => {
    const result = await proposeHead(await proposingContext(locals), { member: params.member });
    if (result.ok) redirect(303, `/households/${params.household}?proposed`);
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // An old sign-in: the page asks to confirm it is them first (ADR-0010 §6).
    redirect(303, `/households/${params.household}/members/${params.member}/propose`);
  },
} satisfies Actions;
