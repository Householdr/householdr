import {
  comparisons,
  feedback,
  members,
  notifications,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { eq, sql } from 'drizzle-orm';
import { queueAccountEmail } from '../accounts/account-email';
import { unlist } from '../notifications/reminders';
import type { Planning } from '../plans/planning';
import type { Clock } from '../ports';
import { changeLog } from './change-log';
import { dropHeadProposals } from './head-proposals';

/** What ending an account's link to a profile needs. */
interface Unlinking {
  householdId: string;
  planning: Planning;
  clock: Clock;
  queue: JobQueue;
}

/**
 * Ends the link of `accountId` to member `memberId`, as head `by` decided (ADR-0010 §5, ADR-0030
 * §3), or the operator, which the activity log doesn't show (§4). The profile keeps its role,
 * history and balance, and the account its other households and its guardianships. What was only the
 * account holder's goes, so whoever is linked next starts fresh: the comparison answers, and the
 * burdens learned from them, the notifications, and the exact completion times and the points of
 * each task, which are hidden from then on. The activity log shows it, once the household has
 * started, and the account gets a security e-mail (ADR-0014 §2). Its caller has decided that it may
 * end, and holds the household, and then the member's row.
 */
export async function endAccountLink(
  tx: Transaction,
  { householdId, planning, clock, queue }: Unlinking,
  { memberId, accountId, by }: { memberId: string; accountId: string; by: string | null },
) {
  if (by) {
    const log = changeLog(tx, { householdId, clock }, { planning, actor: { id: by } });
    await log('account.unlinked', memberId);
  }
  await releaseProfile(tx, clock, memberId);
  await queueAccountEmail(tx, queue, accountId, 'account-unlinked');
}

/**
 * Leaves member `memberId` without its account, which is unlinked or deleted (ADR-0010 §10): the
 * profile keeps its role, history and balance, and what was only the account holder's goes, as
 * `endAccountLink` says. Its caller holds the household and then the member's row.
 */
export async function releaseProfile(tx: Transaction, clock: Clock, memberId: string) {
  await tx
    .update(members)
    .set({
      accountId: null,
      // Stays known, as when a membership ends (ADR-0012 §2, clarification).
      hadAccount: true,
      unlinkedAt: new Date(clock.now().epochMilliseconds),
      remindersEmailAfter: null,
      weekSummaryOf: null,
      weekSummaryRetryAfter: null,
      // Its answers go below, so whoever is linked next is offered a first round of their own.
      firstRoundOver: false,
      version: sql`${members.version} + 1`,
    })
    .where(eq(members.id, memberId));
  await tx.delete(comparisons).where(eq(comparisons.memberId, memberId));
  await tx.delete(feedback).where(eq(feedback.memberId, memberId));
  await tx.delete(notifications).where(eq(notifications.memberId, memberId));
  await unlist(tx, memberId);
  await dropHeadProposals(tx, memberId);
}

/**
 * Whether the account linked to a member now may know what was only the account holder's at `at`: the
 * exact time of something done then, and the points of a task done, or in a plan drafted, then,
 * which tell the burden learned. Not from before another account was unlinked (ADR-0030 §3).
 */
export const isSinceUnlinked = (at: Date, unlinkedAt: Date | null) =>
  unlinkedAt === null || at >= unlinkedAt;
