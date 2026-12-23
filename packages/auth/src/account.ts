import { accounts, credentials, type Database } from '@householdr/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Session } from './sessions';

/**
 * The address of the session's account: what it signs in with and gets its e-mails at, which its
 * security page shows (ADR-0010 §1, §2).
 */
export async function accountAddress(context: { db: Database }, session: Session): Promise<string> {
  const [account] = await context.db
    .select({ email: accounts.email })
    .from(accounts)
    .where(eq(accounts.id, session.accountId));
  if (!account) throw new Error('A session without an account.');
  return account.email;
}

/**
 * Whether the session's account has a password, so its security page offers to change it, or to
 * add one next to its passkeys (ADR-0010 §2), and two-factor for it.
 */
export async function accountHasPassword(
  context: { db: Database },
  session: Session,
): Promise<boolean> {
  const [row] = await context.db
    .select({ id: credentials.id })
    .from(credentials)
    .where(and(eq(credentials.userId, session.accountId), isNotNull(credentials.password)))
    .limit(1);
  return row !== undefined;
}
