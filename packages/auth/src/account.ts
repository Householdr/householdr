import { accounts, credentials, ownAddress, type Database } from '@householdr/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Session } from './sessions';

/**
 * The address of the session's account: what it signs in with and gets its e-mails at, which its
 * security page shows (ADR-0010 §1, §2); null for a managed account, which has none of its own (§7,
 * clarification).
 */
export async function accountAddress(
  context: { db: Database },
  session: Session,
): Promise<string | null> {
  return (await accountShown(context, session)).email;
}

/** What names the session's account: its address, or its name where it is managed (ADR-0010 §7). */
export async function accountLabel(context: { db: Database }, session: Session): Promise<string> {
  const { email, name } = await accountShown(context, session);
  return email ?? name;
}

async function accountShown({ db }: { db: Database }, { accountId }: Session) {
  const [account] = await db
    .select({ email: ownAddress, name: accounts.name })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account) throw new Error('A session without an account.');
  return account;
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
