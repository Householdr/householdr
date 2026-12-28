import {
  managedChildrenOf,
  mayTakeOver,
  openTakeOver,
  takeOverEnded,
  type OpenTakeOver,
  type TakingOver,
} from '@householdr/application';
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
 * When the managed account of the session becomes the child's own, and whether that is checked with
 * them first, or null while they don't take it over (ADR-0043 §1, §3). Behind no
 * flag, as the worker goes on with one that is open too.
 */
export async function becomesOwn({ session }: App.Locals): Promise<OpenTakeOver | null> {
  if (!session?.managed) return null;
  return openTakeOver((await authContext()).db, session.accountId);
}

/**
 * Which of the managed accounts that `account` guards are being taken over, as every guardian sees who
 * is signed in, whatever else they can't do for now (ADR-0043 §3); behind no flag, as `becomesOwn`.
 */
export async function takenOverOf(
  context: Awaited<ReturnType<typeof authContext>>,
  account: string,
) {
  const taking = [];
  for (const { id, name } of await managedChildrenOf(context, account)) {
    const open = await openTakeOver(context.db, id);
    if (open) taking.push({ id, name, ...open });
  }
  return taking;
}

/** Whether the child whose session it is hasn't seen yet that it ended (ADR-0043 §4). */
export async function becomesOwnNoMore({ session }: App.Locals): Promise<boolean> {
  if (!session?.managed) return false;
  return takeOverEnded((await authContext()).db, session.accountId);
}
