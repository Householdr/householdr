import { managedChildrenOf } from '@householdr/application';
import { mayApproveDevices } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';

/** The adult signed in, while children's accounts are released (CODE-20); a child guards nobody. */
export async function guardian(locals: App.Locals) {
  if (!locals.flags['children-accounts']) error(404);
  return reporter(locals);
}

/**
 * The adult signed in, whatever is released of children's accounts: a guardian sees that a child takes
 * their account over, and reports it, while one is open, as the worker goes on too (ADR-0043 §3).
 */
export async function reporter(locals: App.Locals) {
  if (!locals.flags['sign-in']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const context = await authContext();
  if (!(await mayApproveDevices(context, locals.session))) error(403);
  return { context, session: locals.session, account: locals.session.accountId };
}

/**
 * The child whose managed account `account` guards that a page is about, by the `id` in its address;
 * undefined if they guard no such one.
 */
export const guardedChild = async (
  context: Parameters<typeof managedChildrenOf>[0],
  account: string,
  id: string,
) => (await managedChildrenOf(context, account)).find((child) => child.id === id);
