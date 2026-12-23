import type { FlagKey } from '@householdr/application';
import { signedInRecently } from '@householdr/auth';
import { error } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';

/**
 * The household's context for an action that needs a recent sign-in (ADR-0010 §6), with whether
 * theirs is. The guard has checked that they are one of its members (ADR-0017 §2). A page that isn't
 * released yet exists only while its `flag` is on (CODE-20).
 */
export async function signInContext(locals: App.Locals, flag?: FlagKey) {
  if (flag && !locals.flags[flag]) error(404);
  if (!locals.membership || !locals.session) error(404);
  const context = await authContext();
  const recentSignIn = await signedInRecently(context, locals.session);
  return { db: context.db, clock: context.clock, ...locals.membership, recentSignIn };
}
