import { mayApproveDevices } from '@householdr/auth';
import { error, redirect } from '@sveltejs/kit';
import { authContext } from '#lib/server/auth.js';

/** The adult signed in, while children's accounts are released (CODE-20); a child guards nobody. */
export async function guardian(locals: App.Locals) {
  if (!locals.flags['sign-in'] || !locals.flags['children-accounts']) error(404);
  if (!locals.session) redirect(303, '/sign-in');
  const context = await authContext();
  if (!(await mayApproveDevices(context, locals.session))) error(403);
  return { context, session: locals.session, account: locals.session.accountId };
}
