import { deleteProfile, profileToDelete } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for a head deleting a profile; the guard has checked that they are one of
 * its members (ADR-0017 §2), and this whether their sign-in is recent, which it needs as removing a
 * member does (ADR-0010 §6). The page exists only while its release flag is on (CODE-20).
 */
async function deletingContext(locals: App.Locals) {
  if (!locals.flags['profile-deletion'] || !locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  return { db: context.db, clock: context.clock, ...locals.membership, recentSignIn };
}

/** The profile a head is asked to confirm deleting (ADR-0012 §6). */
export const load = (async ({ locals, params }) => {
  const result = await profileToDelete(await deletingContext(locals), { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, consent, birthDate, guarded, confirm, logged } = result;
  return { household, name, consent, birthDate, guarded, confirm, logged };
}) satisfies PageServerLoad;

export const actions = {
  // Deletes the profile, then shows the household without it, or for a former member's, the
  // balances, whose page led here (ADR-0012 §6, clarification).
  default: async ({ locals, params }) => {
    const context = await deletingContext(locals);
    const result = await deleteProfile(context, { member: params.member });
    if (result.ok) {
      const next = result.former ? '/balances?deleted' : '?removed';
      redirect(303, `/households/${params.household}${next}`);
    }
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // The page says that another guardian has a say (ADR-0029), or, after an old sign-in, asks to
    // confirm it is them first (ADR-0010 §6).
    redirect(303, `/households/${params.household}/members/${params.member}/delete`);
  },
} satisfies Actions;
