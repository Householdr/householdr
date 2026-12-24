import { accountGuardians, accounts, type Database, type Transaction } from '@householdr/db';
import { canForAccount, type Account, type AccountAction } from '@householdr/domain';
import { eq } from 'drizzle-orm';

/**
 * Account `id` as account-level permissions see it (ADR-0010 §7, §9): whether it is a child's
 * managed account, and who its guardians are. One that is gone meanwhile is nobody's child, so what
 * its holder sent twice still ends as it did the first time (CODE-19).
 */
export async function accountOf(db: Database | Transaction, id: string): Promise<Account> {
  const rows = await db
    .select({ managed: accounts.managed, guardian: accountGuardians.guardianId })
    .from(accounts)
    .leftJoin(accountGuardians, eq(accountGuardians.childId, accounts.id))
    .where(eq(accounts.id, id));
  return {
    id,
    managed: rows[0]?.managed ?? false,
    guardians: rows.flatMap(({ guardian }) => guardian ?? []),
  };
}

/**
 * Whether account `id`, signed in, may do `action` to itself (ADR-0017 §2): a managed account may do
 * little of its own, as its guardians act for it (ADR-0010 §7). No action on one's own account waits
 * for two factors here but starting a household, which asks for them itself.
 */
export async function canForOwnAccount(
  db: Database | Transaction,
  id: string,
  action: Exclude<AccountAction, 'household.create'>,
): Promise<boolean> {
  return canForAccount({ account: id, twoFactor: false }, action, await accountOf(db, id));
}
