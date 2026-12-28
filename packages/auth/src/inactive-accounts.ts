import {
  deleteAccount,
  inactivityOn,
  showsAgain,
  type Clock,
  type Flags,
  type Logger,
} from '@householdr/application';
import { accountGuardians, accounts, type JobQueue, type Transaction } from '@householdr/db';
import { and, desc, eq, exists, isNotNull, isNull, lte, not, or, sql } from 'drizzle-orm';
import { holdForDeletion } from './account-deletion';
import { queueAccountEmail } from './account-emails';
import { isInactive, type InactiveContext } from './account-warning';
import { unwarned } from './suspension';

// Accounts nobody used for 24 months (ADR-0012 §5, clarifications): their holder is warned by e-mail,
// and they are deleted 30 days later unless the holder signs in, which forgets the warning
// (`useAccount`). For a child's managed account, its guardians are warned (ADR-0033).

/** What deleting them takes, with the flags for what becomes of the tasks they leave. */
interface DeletingContext extends InactiveContext {
  queue: JobQueue;
  flags?: Flags;
}

/**
 * Deletes the inactive accounts whose holder was told of it at least 30 days ago, and queues the
 * warning to the others. An account is deleted as its holder does it, shown as “Former member”
 * (`deleteAccount`), and never without an e-mail that was sent. Managed accounts go first, so that
 * those who guard them can go the same night (`isDue`). Running twice does nothing more (CODE-19), and one
 * account's error doesn't keep the others from their turn (CODE-3): it is logged by its ID, and the
 * job fails at the end. It logs how many warnings weren't sent the last time, for the operator.
 */
export async function deleteInactiveAccounts(context: DeletingContext & { logger: Logger }) {
  const { db, clock, logger } = context;
  const { today, inactiveSince } = inactivityOn(clock);
  const inactive = sql`(${isInactive(db, inactiveSince)})`;
  // Such as a guardian whose child used their account since: they are warned anew before anything.
  await db
    .update(accounts)
    .set(unwarned)
    .where(and(isNotNull(accounts.warningQueuedOn), not(inactive)));
  const found = await db
    .select({ id: accounts.id, deletionDay: accounts.deletionDay })
    .from(accounts)
    .where(inactive)
    .orderBy(desc(accounts.managed));
  let failed = 0;
  let unsent = 0;
  for (const { id, deletionDay } of found) {
    try {
      if (deletionDay === null) {
        if (await warn(context, id)) unsent += 1;
      } else if (deletionDay <= today) await erase(context, id);
    } catch (error) {
      failed += 1;
      logger.error('inactive-accounts.failed', { account: id }, error);
    }
  }
  if (unsent > 0) logger.warn('inactive-accounts.not-warned', { accounts: unsent });
  if (failed > 0) {
    throw new Error(
      `inactive-accounts.failed: ${String(failed)} of ${String(found.length)} accounts`,
    );
  }
}

/** What deleting account `id` takes: nobody is signed in, so what counts is that it is still due. */
const deleting = ({ db, clock, queue, flags }: DeletingContext, id: string) => ({
  ...(flags && { flags }),
  db,
  clock,
  queue,
  account: id,
  // The warning and its 30 days stand in for a recent sign-in, and for the guardians' say.
  recentSignIn: true,
  inactive: true,
  holdAccount: (tx: Transaction) =>
    holdForDeletion(tx, { accountId: id, stillDue: () => isDue(tx, clock, id) }),
});

/**
 * Whether the account, which the caller holds, is still inactive, and its holder was told in time.
 * Not that of someone who still guards a managed account: that goes first, on its own day (ADR-0033).
 */
async function isDue(tx: Transaction, clock: Clock, id: string) {
  const { today, inactiveSince } = inactivityOn(clock);
  const guards = tx
    .select({ child: accountGuardians.childId })
    .from(accountGuardians)
    .where(eq(accountGuardians.guardianId, accounts.id));
  const [due] = await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(
        ...[eq(accounts.id, id), isInactive(tx, inactiveSince), lte(accounts.deletionDay, today)],
        not(exists(guards)),
      ),
    );
  return due !== undefined;
}

/**
 * Queues the warning to account `id`, unless one was queued less than a week ago. Returns whether an
 * earlier one wasn't sent.
 */
async function warn(context: InactiveContext & { queue: JobQueue }, id: string) {
  const { today, inactiveSince, warnAgainSince } = inactivityOn(context.clock);
  return context.db.transaction(async (tx) => {
    const [account] = await tx
      .select({ queuedOn: accounts.warningQueuedOn })
      .from(accounts)
      .where(
        and(
          eq(accounts.id, id),
          isInactive(tx, inactiveSince),
          isNull(accounts.deletionDay),
          or(isNull(accounts.warningQueuedOn), lte(accounts.warningQueuedOn, warnAgainSince)),
        ),
      )
      .for('no key update');
    if (!account) return false;
    await tx.update(accounts).set({ warningQueuedOn: today }).where(eq(accounts.id, id));
    await queueAccountEmail(tx, context.queue, id, 'account-inactive');
    return account.queuedOn !== null;
  });
}

async function erase(context: DeletingContext, id: string) {
  const result = await deleteAccount(deleting(context, id), {
    shownAs: 'former member',
    // There is no page that said what it does, so it does whatever it does by now.
    expected: '',
    shownAgain: showsAgain,
  });
  // `signed-out` says that it isn't due: used or suspended at that very moment, or it guards a child.
  if (!result.ok && result.error !== 'signed-out') {
    throw new Error(`An inactive account that couldn’t be deleted: ${result.error}`);
  }
}
