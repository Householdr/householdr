import { error, redirect } from '@sveltejs/kit';
import { authContext } from './auth.js';

/** Who is signed in, for the pages about their own account (ADR-0012 §6), and what those pages need. */
export async function ownAccount(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const { db, clock, queue, counterKey } = await authContext();
  const { session } = locals;
  return { db, clock, queue, counterKey, session, account: session.accountId };
}
