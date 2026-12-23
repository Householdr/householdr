import { accounts, credentials, type Database, type Transaction } from '@householdr/db';
import { and, eq, inArray, type SQL } from 'drizzle-orm';

interface Context {
  db: Database | Transaction;
}

/** The query for the hash the password of the account `whose` condition finds is stored as. */
const stored = ({ db }: Context, whose: SQL) =>
  db
    .select({ hash: credentials.password })
    .from(credentials)
    .where(and(eq(credentials.providerId, 'credential'), whose));

/** The condition that finds the password of the account at `email`. */
const at = ({ db }: Context, email: string) =>
  inArray(
    credentials.userId,
    db.select({ id: accounts.id }).from(accounts).where(eq(accounts.email, email)),
  );

/** The hash the password of the account at `email` is stored as, or null if it has none. */
export async function passwordHashAt(context: Context, email: string) {
  const [row] = await stored(context, at(context, email));
  return row?.hash ?? null;
}

/** The same, once a change of the password that is under way is done. */
export async function settledPasswordHashAt(context: Context, email: string) {
  const [row] = await stored(context, at(context, email)).for('share');
  return row?.hash ?? null;
}

/** The same for the account `accountId`, once a change under way is done. */
export async function settledPasswordHash(context: Context, accountId: string) {
  const [row] = await stored(context, eq(credentials.userId, accountId)).for('share');
  return row?.hash ?? null;
}
