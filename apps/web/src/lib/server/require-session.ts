import type { Session } from '@householdr/auth';
import { error } from '@sveltejs/kit';

/**
 * The session a form or an endpoint works with. The guard has already sent a request without one to
 * the sign-in page.
 */
export function requireSession(locals: App.Locals): Session {
  if (!locals.session) error(401);
  return locals.session;
}
