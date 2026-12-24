import { accounts, credentials, passkeys, type Database, type Transaction } from '@householdr/db';
import { hasTwoFactors, type SignInMethods } from '@householdr/domain';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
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
  const [[passkey], [password], [account]] = await Promise.all([
    db.select({ id: passkeys.id }).from(passkeys).where(otherPasskeys).limit(1),
    db
      .select({ id: credentials.id })
      .from(credentials)
      .where(and(eq(credentials.userId, accountId), isNotNull(credentials.password)))
      .limit(1),
    db.select({ totp: accounts.twoFactorEnabled }).from(accounts).where(eq(accounts.id, accountId)),
  ]);
  return {
    passkey: passkey !== undefined,
    password: password !== undefined,
    totp: account?.totp ?? false,
  };
}

/**
 * Whether the account can do what only heads and guardians can: it signs in with two factors
 * (ADR-0010 §3), nobody got back into it with a recovery code in the last 7 days (ADR-0030 §2), and
 * it isn't managed, so that its address was confirmed (ADR-0010 §7, clarification).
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
