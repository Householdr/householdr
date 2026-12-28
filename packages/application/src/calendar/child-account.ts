import { accountHouseholds, accounts, inHousehold, members, type Database } from '@householdr/db';
import { eq } from 'drizzle-orm';

/**
 * Whether the account is a child's: one its guardians manage or that has a birth date, which it
 * loses at 18, also in no household, or a child in any of its households. A child has no calendar
 * (ADR-0041 §3).
 */
export async function isChildAnywhere(db: Database, accountId: string): Promise<boolean> {
  const [account] = await db
    .select({ managed: accounts.managed, birthDate: accounts.birthDate })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (account && (account.managed || account.birthDate !== null)) return true;
  for (const id of await accountHouseholds(db, accountId)) {
    const [member] = await inHousehold(db, id, (tx) =>
      tx.select({ role: members.role }).from(members).where(eq(members.accountId, accountId)),
    );
    if (member?.role === 'child') return true;
  }
  return false;
}
