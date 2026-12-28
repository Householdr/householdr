import { accountEmails, accounts, sessions, verifications, type Transaction } from '@householdr/db';
import { eq, like, or } from 'drizzle-orm';
import { forgetEmailChanges, forgetStopLinks } from './account-emails';
import { factorChallengesOf } from './factor';
import { addingConfirmationsOf } from './passkeys';
import { settledPasswordHash } from './stored-password';
import { holdSuspension } from './suspension';
import { stepBindingsOf } from './two-factor-step';

/**
 * Who asked for the deletion: a session of the account, or without one a guardian, the operator or a
 * job.
 */
interface Asking {
  id?: string;
  accountId: string;
  /**
   * Whether the job that deletes inactive accounts, the operator for a managed account, or the
   * guardian who asks still may, once the account is held.
   */
  stillDue?: () => Promise<boolean>;
}

/** What came of holding an account to delete it. */
export type HeldForDeletion =
  | 'held'
  /** It is deleted already. */
  | 'gone'
  /**
   * The session that asked for it has ended, though the account is there; or, without a session, the
   * account isn't suspended or managed any more, was used since and so isn't inactive, or its
   * guardian's session has ended.
   */
  | 'signed-out';

/**
 * Drops what of the account's its key doesn't take along when it is deleted, inside `tx`, and holds
 * the account until that ends: its e-mails not sent yet, and all its short-lived links, challenges
 * and steps. Only for the session that asked for the deletion, while that hasn't ended, as every
 * change made from one (`whileSignedIn`), or without one for the operator, while the account is
 * suspended (ADR-0018 §2, clarification), or while `stillDue`.
 *
 * First in the order every change of an account holds what it needs (`holds.ts`), and then, with the
 * account held, once more for its e-mails and all its links. That second time is out of that order,
 * but of what comes before the account it finds only what was added since the first. Should someone
 * use such a link at that very moment, the database makes one of the two give way; the deletion, if
 * that is the one, is made again.
 */
export async function holdForDeletion(
  tx: Transaction,
  { id: session, accountId, stillDue }: Asking,
): Promise<HeldForDeletion> {
  await tx.delete(accountEmails).where(eq(accountEmails.accountId, accountId));
  await forgetEmailChanges(tx, accountId);
  await forgetStopLinks(tx, accountId);
  await tx.delete(verifications).where(addingConfirmationsOf(accountId));
  const [held] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('update');
  if (!held) return 'gone';
  const open = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.userId, accountId))
    .for('update');
  const may =
    session === undefined
      ? await (stillDue?.() ?? holdSuspension(tx, accountId))
      : open.some(({ id }) => id === session);
  if (!may) return 'signed-out';
  // What was added since. No e-mail, and no link sent by one, can be added while the account is held.
  // A challenge or a sign-in's step still can, at that very moment: without the account it is good
  // for nothing, and it expires by itself within minutes.
  await tx.delete(accountEmails).where(eq(accountEmails.accountId, accountId));
  const passwordHash = await settledPasswordHash({ db: tx }, accountId);
  await tx.delete(verifications).where(
    or(
      // They name the account, but for two that go by its password or its session.
      like(verifications.value, `%${accountId}%`),
      passwordHash ? stepBindingsOf(passwordHash) : undefined,
      ...open.map(({ id }) => factorChallengesOf(id)),
    ),
  );
  return 'held';
}
