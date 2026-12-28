import { accounts, credentials, passkeys, type Database, type Transaction } from '@householdr/db';
import { codeBeside, hasTwoFactors, type CodeBeside, type SignInMethods } from '@householdr/domain';
import { and, eq, exists, isNotNull, ne, sql } from 'drizzle-orm';
import { recoveryWait } from '../accounts/recovery-wait';
import type { Clock } from '../ports';

/**
 * How the account signs in: with a passkey, a password, and codes from an app (ADR-0010 §2). With
 * `withoutPasskey`, as it would once that passkey is gone.
 */
export async function signInMethods(
  db: Database | Transaction,
  accountId: string,
  withoutPasskey?: string,
): Promise<SignInMethods> {
  const otherPasskeys = and(
    eq(passkeys.userId, accountId),
    withoutPasskey === undefined ? undefined : ne(passkeys.id, withoutPasskey),
  );
  const password = and(eq(credentials.userId, accountId), isNotNull(credentials.password));
  // In one query, so that all three are of the same moment.
  const [methods] = await db
    .select({
      passkey: sql<boolean>`${exists(db.select({ id: passkeys.id }).from(passkeys).where(otherPasskeys))}`,
      password: sql<boolean>`${exists(db.select({ id: credentials.id }).from(credentials).where(password))}`,
      totp: accounts.twoFactorEnabled,
    })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  return methods ?? { passkey: false, password: false, totp: false };
}

/**
 * Which code the account's password, or a link e-mailed to it, needs beside it to change how the
 * account signs in; null for none (ADR-0037 §1). This is the one place that says so.
 */
export async function accountCode(
  db: Database | Transaction,
  accountId: string,
): Promise<CodeBeside | null> {
  return codeBeside(await signInMethods(db, accountId));
}

/**
 * Whether the account can do what only heads and guardians can: every way into it takes two factors
 * (ADR-0010 §3, ADR-0037 §1), nobody got back into it with a recovery code in the last 7 days
 * (ADR-0030 §2), and it isn't managed, so that its address was confirmed (ADR-0010 §7, clarification).
 */
export async function hasHeadPowers(
  context: { db: Database | Transaction; clock: Clock },
  accountId: string,
): Promise<boolean> {
  if (await recoveryWait(context, accountId)) return false;
  const [account] = await context.db
    .select({ managed: accounts.managed })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (account?.managed) return false;
  return hasTwoFactors(await signInMethods(context.db, accountId));
}
