import { accounts, credentials, passkeys, type Database, type Transaction } from '@householdr/db';
import type { SignInMethods } from '@householdr/domain';
import { and, eq, isNotNull, ne } from 'drizzle-orm';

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
