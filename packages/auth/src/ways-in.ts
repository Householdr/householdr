import { credentials, passkeys, type Database, type Transaction } from '@householdr/db';
import { eq } from 'drizzle-orm';

/** The ways the account `accountId` has to sign in on its own. */
export async function waysIn(
  db: Database | Transaction,
  accountId: string,
): Promise<{ passkey: boolean; password: boolean }> {
  return {
    passkey: (await db.$count(passkeys, eq(passkeys.userId, accountId))) > 0,
    password: (await db.$count(credentials, eq(credentials.userId, accountId))) > 0,
  };
}

/**
 * Whether the account has neither a passkey nor a password, as a child's has right after they took it
 * over (ADR-0010 §7, §8, clarifications).
 */
export async function hasNoWayIn(db: Database | Transaction, accountId: string): Promise<boolean> {
  const { passkey, password } = await waysIn(db, accountId);
  return !passkey && !password;
}
