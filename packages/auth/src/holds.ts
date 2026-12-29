import { accounts, sessions, type Database, type Transaction } from '@householdr/db';
import { and, eq } from 'drizzle-orm';

// What the changes of an account hold until they are done, always in this order, so no two wait for
// each other in a circle: its unsent e-mails, its links to confirm a new address or to stop its being
// taken over and its confirmations to add a passkey, the account, its links to reset the password, its
// sessions, and then its password, passkeys, two-factor or recovery codes; and last, that it is being
// taken over. Where its households are held too, they come first. The e-mails about a take-over that are
// written while the account is held are also only dropped while it is (`forgetHeldEmails`).

/** The account is gone, though a session or a link of it was there. */
export class AccountGone extends Error {}

/**
 * Holds the account's row until the transaction `tx` ends, and says whether its TOTP is on. Every
 * change that can take away a second factor holds it first and checks in the same transaction, so
 * two at once wait for each other: removing a head's passkey and turning their TOTP off together
 * can't leave them with neither (ADR-0010 §3).
 *
 * A transaction that also locks the account's passkeys or two-factor holds the account first. An
 * account e-mail locks it too, through its foreign key, so one that queues it last would otherwise
 * lock the two the other way round, and wait in a circle with one that holds the account.
 */
export async function holdAccount(tx: Transaction, accountId: string) {
  const [account] = await tx
    .select({ totp: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('update');
  if (!account) throw new AccountGone('No such account.');
  return account;
}

/** The session a change was asked from ended before the change was made. */
class SessionEnded extends Error {}

/**
 * Makes a change asked from `session` in one transaction, or undoes it if the session ended in the
 * meantime, such as by a reset of the password (ADR-0010 §8): the factor checked for it before then
 * no longer counts, so the answer is as without one (ADR-0028 §3). `change` calls `hold` before it
 * writes to its passkeys, password or two-factor, and after its e-mails and links. Whatever ends the
 * session then waits for the change. The account is held with it, the way an account e-mail's foreign
 * key does, since that comes first in the order above. A change that needs a stronger hold on the
 * account takes that before it calls `hold`: confirming an address by its own update.
 */
export async function whileSignedIn<T>(
  { db }: { db: Database },
  session: { id: string; accountId: string },
  change: (tx: Transaction, hold: () => Promise<void>) => Promise<T>,
): Promise<T | { ok: false; error: 'factor' }> {
  try {
    return await db.transaction((tx) =>
      change(tx, async () => {
        await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(eq(accounts.id, session.accountId))
          .for('key share');
        const [held] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(eq(sessions.id, session.id), eq(sessions.userId, session.accountId)))
          .for('key share');
        if (!held) throw new SessionEnded();
      }),
    );
  } catch (error) {
    if (error instanceof SessionEnded) return { ok: false, error: 'factor' };
    throw error;
  }
}
