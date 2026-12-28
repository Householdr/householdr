import { mayTakeOver, type TakingOver } from '@householdr/application';
import type { Session } from '@householdr/auth';
import type { authContext } from './auth.js';

/**
 * Who may take over the managed account of `session` here (ADR-0010 §7), a child from the consent
 * age or someone who turned 18, while children's accounts are released (CODE-20).
 */
export const takesOver = async (
  { flags }: App.Locals,
  context: Awaited<ReturnType<typeof authContext>>,
  session: Session,
): Promise<TakingOver | null> =>
  flags['children-accounts'] ? mayTakeOver(context, session.accountId) : null;
