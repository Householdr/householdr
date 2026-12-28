import {
  askToDeleteProfile,
  deleteProfile,
  livesAlone,
  profileToDelete,
} from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error, fail, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * The household's context for a head deleting a profile; the guard has checked that they are one of
 * its members (ADR-0017 §2), and this whether their sign-in is recent, which it needs as removing a
 * member does (ADR-0010 §6).
 */
async function deletingContext(locals: App.Locals) {
  if (!locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  const { db, clock, queue, counterKey } = context;
  const asks = { queue, counterKey, account: locals.session.accountId };
  return { db, clock, ...locals.membership, recentSignIn, asks };
}

/** The profile a head is asked to confirm deleting (ADR-0012 §6). */
export const load = (async ({ locals, params }) => {
  const result = await profileToDelete(await deletingContext(locals), { member: params.member });
  if (!result.ok) error(result.error === 'not-found' ? 404 : 403);
  const { household, name, consent, birthDate, guarded, confirm, logged } = result;
  // Once released, the other guardians can be asked, though not about a former member (ADR-0029).
  const asks = guarded && name !== null && locals.flags['children-accounts'];
  return {
    ...{ household, name, consent, birthDate, guarded, confirm, logged },
    ...{ asks, asked: result.asked },
  };
}) satisfies PageServerLoad;

export const actions = {
  // Deletes the profile, then shows the household without it, or for a former member's, the page that
  // led here: the balances (ADR-0012 §6, clarification), or alone, the household's (ADR-0036 §2).
  default: async ({ locals, params, request }) => {
    const context = await deletingContext(locals);
    const again = `/households/${params.household}/members/${params.member}/delete`;
    if (locals.flags['children-accounts'] && (await request.formData()).has('ask')) {
      const asked = await askToDeleteProfile(context, { member: params.member });
      if (asked.ok) redirect(303, '/children?changed=request-asked');
      if (asked.error === 'later') return fail(429, { later: true });
      // The page, loaded again, says what is in the way.
      redirect(303, again);
    }
    const result = await deleteProfile(context, { member: params.member });
    if (result.ok) {
      const household = `/households/${params.household}`;
      if (!result.former) redirect(303, `${household}?removed`);
      redirect(303, `${household}${(await livesAlone(context)) ? '' : '/balances'}?deleted`);
    }
    if (result.error === 'not-found') error(404);
    if (result.error === 'not-allowed') error(403);
    // The page says that another guardian has a say (ADR-0029), or, after an old sign-in, asks to
    // confirm it is them first (ADR-0010 §6).
    redirect(303, again);
  },
} satisfies Actions;
