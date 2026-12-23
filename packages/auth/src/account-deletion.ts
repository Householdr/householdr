import { accountEmails, accounts, verifications, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';
import { forgetEmailChanges } from './account-emails';
import { addingConfirmationsOf } from './passkeys';

/**
 * Drops what of the account's its key doesn't take along when it is deleted, inside `tx`, and holds
 * the account until that ends: its e-mails not sent yet, its links to confirm a new address, which
 * hold that address, its confirmations to add a passkey and its links to reset the password. False
 * if the account is gone already. In the order every change of an account holds them (`holds.ts`).
 */
export async function holdForDeletion(tx: Transaction, accountId: string): Promise<boolean> {
  await dropWaiting(tx, accountId);
  const [held] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('update');
  if (!held) return false;
  // Once more, for what was asked while this waited for the account; none can be now it is held.
  await dropWaiting(tx, accountId);
  await tx
    .delete(verifications)
    .where(and(eq(verifications.purpose, 'password-reset'), eq(verifications.value, accountId)));
  return true;
}

/** Drops the account's e-mails not sent yet, and its links and confirmations taken before it. */
async function dropWaiting(tx: Transaction, accountId: string) {
  await tx.delete(accountEmails).where(eq(accountEmails.accountId, accountId));
  await forgetEmailChanges(tx, accountId);
  await tx.delete(verifications).where(addingConfirmationsOf(accountId));
}
