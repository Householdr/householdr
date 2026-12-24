import { mayTakeOver } from '@householdr/application';
import type { Session } from '@householdr/auth';
import type { authContext } from './auth.js';

/**
 * Whether a child may take over the account of `session` here (ADR-0010 §7): from the consent age,
 * while children's accounts are released, and reset links, which make the new way to sign in (§8,
 * CODE-20).
 */
export const takesOver = async (
  { flags }: App.Locals,
  context: Awaited<ReturnType<typeof authContext>>,
  session: Session,
): Promise<boolean> =>
  flags['children-accounts'] &&
  flags['password-reset'] &&
  (await mayTakeOver(context, session.accountId));
