import { signedInRecently } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';

/**
 * The household's context for an action that needs a recent sign-in (ADR-0010 §6), with whether
 * theirs is. The guard has checked that they are one of its members (ADR-0017 §2).
 */
export async function signInContext(locals: App.Locals) {
  if (!locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  const { db, clock, queue } = context;
  return { db, clock, queue, ...locals.membership, recentSignIn };
}
