import {
  accountEmails,
  accountSuspended,
  householdPaused,
  households,
  inHousehold,
  members,
  queueJob,
  unopenedHouseholds,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import { eachHousehold } from './each-household';
import { isCurrentMember } from './former-members';
import { inactivityOn } from './last-opened';
import { detachConsents } from './parental-consent';

// Households nobody opened for 24 months (ADR-0012 §5, clarifications): their heads are warned by
// e-mail, and they are deleted 30 days later unless a member with an account opens them, which
// forgets the warning (`keepOpened`).

interface InactiveContext {
  db: Database;
  clock: Clock;
}

/** Whether the household of `tx` is open, not paused, and was last opened 24 months ago or more. */
async function isInactive(tx: Transaction, id: string, since: string) {
  const [row] = await tx
    .select({ id: households.id })
    .from(households)
    .where(and(isNull(households.closedAt), lte(households.lastOpenedOn, since)));
  return row !== undefined && !(await householdPaused(tx, id));
}

/** The heads who can open the household, and the day each was told it is deleted, if they were. */
const headsToWarn = async (tx: Transaction) => {
  const heads = await tx
    .select({
      account: members.accountId,
      deletionDay: members.deletionDay,
      suspended: accountSuspended(members.accountId),
    })
    .from(members)
    .where(and(eq(members.role, 'head'), isCurrentMember, isNotNull(members.accountId)));
  return heads.filter(({ suspended }) => !suspended);
};

/**
 * Deletes the inactive households whose heads were told of it at least 30 days ago, on the last day
 * any of them was told, and queues the warning to the heads of the others. Without a head who was
 * told, as no e-mail could be sent or the head role passed on since, they are warned again, and
 * nothing is deleted. A household is deleted as a closed one is after its 14 days, with everything in
 * it but the consent records (`deleteClosedHouseholds`), and nobody is told (ADR-0018 §8). Running
 * twice does nothing more (CODE-19), and one household's error doesn't keep the others from their
 * turn (`eachHousehold`). It logs how many warnings weren't sent the last time, for the operator.
 */
export async function deleteInactiveHouseholds(
  context: InactiveContext & { queue: JobQueue; logger: Logger },
) {
  const { db, clock, queue, logger } = context;
  const now = clock.now();
  const { today, inactiveSince, warnAgainSince } = inactivityOn(clock);
  const ids = await unopenedHouseholds(db, inactiveSince);
  let unsent = 0;
  try {
    await eachHousehold(ids, { logger, event: 'inactive-households.failed' }, async (id) => {
      const again = await inHousehold(db, id, async (tx) => {
        // First, and as strongly as deleting it will, as for a closed one. Whoever opened it before
        // this has it is seen; whoever does after waits for nothing (`keepOpened`).
        const [household] = await tx
          .select({ warningQueuedOn: households.warningQueuedOn })
          .from(households)
          .for('update');
        if (!household || !(await isInactive(tx, id, inactiveSince))) return false;
        const heads = await headsToWarn(tx);
        const told = heads.flatMap(({ deletionDay }) => deletionDay ?? []).sort();
        const day = told.at(-1);
        if (day !== undefined) {
          if (day > today) return false;
          await detachConsents(tx, now, { householdId: id });
          // The rest of the household's rows go with it.
          await tx.delete(households).where(eq(households.id, id));
          return false;
        }
        const { warningQueuedOn } = household;
        if (warningQueuedOn && warningQueuedOn > warnAgainSince) {
          return false;
        }
        await tx.update(households).set({ warningQueuedOn: today });
        for (const { account } of heads) {
          const [email] = await tx
            .insert(accountEmails)
            .values({ kind: 'household-inactive', accountId: account, householdId: id })
            .returning({ id: accountEmails.id });
          if (!email) throw new Error('No account e-mail was written.');
          await queueJob(queue, tx, 'account-email', { id: email.id });
        }
        return warningQueuedOn !== null;
      });
      if (again) unsent += 1;
    });
  } finally {
    if (unsent > 0) logger.warn('inactive-households.not-warned', { households: unsent });
  }
}

/** The household and the head's account an e-mail that warns of deleting it is about. */
interface Warned {
  household: string;
  account: string;
}

/** That the member is `account`, still a head of the household. */
const isHead = (account: string) =>
  and(eq(members.accountId, account), eq(members.role, 'head'), isCurrentMember);

/**
 * What the e-mail that warns head `account` says, if it is sent now: the household's name, and the
 * day it is deleted. Null when it no longer needs to be, as someone opened it, it closed or is gone,
 * or they are no longer its head.
 */
export async function householdWarning(
  { db, clock }: InactiveContext,
  { household, account }: Warned,
): Promise<{ name: string; deletionDay: string } | null> {
  const { inactiveSince, deletionDay } = inactivityOn(clock);
  return inHousehold(db, household, async (tx) => {
    const [row] = await tx
      .select({ name: households.name })
      .from(households)
      .innerJoin(members, eq(members.householdId, households.id))
      .where(isHead(account));
    if (!row || !(await isInactive(tx, household, inactiveSince))) return null;
    return { name: row.name, deletionDay };
  });
}

/**
 * Keeps that head `account` was told the household is deleted on `day`, as the e-mail was sent,
 * unless someone opened the household meanwhile. Only from then on can it be deleted.
 */
export async function householdWarned(
  { db }: Pick<InactiveContext, 'db'>,
  { household, account }: Warned,
  day: string,
) {
  await inHousehold(db, household, async (tx) => {
    // Held first, as everyone who changes both does.
    const [warning] = await tx
      .select({ queuedOn: households.warningQueuedOn })
      .from(households)
      .for('no key update');
    if (!warning?.queuedOn) return;
    await tx.update(members).set({ deletionDay: day }).where(isHead(account));
  });
}
