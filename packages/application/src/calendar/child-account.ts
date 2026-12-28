import { accountHouseholds, inHousehold, members, type Database } from '@householdr/db';
import { eq } from 'drizzle-orm';

/** Whether the account is a child's in any of its households: a child has no calendar (ADR-0041 §3). */
export async function isChildAnywhere(db: Database, accountId: string): Promise<boolean> {
  for (const id of await accountHouseholds(db, accountId)) {
    const [member] = await inHousehold(db, id, (tx) =>
      tx.select({ role: members.role }).from(members).where(eq(members.accountId, accountId)),
    );
    if (member?.role === 'child') return true;
  }
  return false;
}
