import { mayTakeOver, takesOverOn, type TakingOver } from '@householdr/application';
import type { Session } from '@householdr/auth';
import { authContext } from './auth.js';

/**
 * Who may take over the managed account of `session` here (ADR-0010 §7), a child from the consent
 * age or someone who turned 18, while children's accounts are released, and reset links, which make
 * the new way to sign in (§8, CODE-20).
 */
export const takesOver = async (
  { flags }: App.Locals,
  context: Awaited<ReturnType<typeof authContext>>,
  session: Session,
): Promise<TakingOver | null> =>
  flags['children-accounts'] && flags['password-reset']
    ? mayTakeOver(context, session.accountId)
    : null;

/**
 * The day on which the managed account of the session becomes the child's own, or null while they
 * don't take it over (ADR-0043 §1).
 */
export async function becomesOwnOn({ flags, session }: App.Locals): Promise<string | null> {
  if (!flags['children-accounts'] || !session?.managed) return null;
  return takesOverOn((await authContext()).db, session.accountId);
}
