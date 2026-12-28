import {
  assignments,
  households,
  members,
  queueJob,
  suspensions,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNotNull, isNull, max, ne } from 'drizzle-orm';
import type { Clock } from '../ports';
import { forgetTold } from '../notifications/reminders';
import { isCurrentMember } from './former-members';
import { hasHeadPowers } from './sign-in-methods';

// How a household closes, and the one rule for deleting it (ADR-0012 §6, clarification): each of its
// heads agreed or didn't, the first to do so started it, and it closes once every head it has now
// agreed. Everyone who changes this, or who its heads are, holds the planning lock (`planningOf`).

/** The household's heads now, and whether each agreed to delete it. */
export const headsOf = (tx: Transaction) =>
  tx
    .select({ id: members.id, name: members.name, agreed: members.agreedToDelete })
    .from(members)
    .where(and(eq(members.role, 'head'), isCurrentMember));

/** The heads a deletion that has started still waits for; none when there is no deletion. */
export async function headsToAgree(tx: Transaction): Promise<Set<string>> {
  const heads = await headsOf(tx);
  if (!heads.some(({ agreed }) => agreed)) return new Set();
  return new Set(heads.filter(({ agreed }) => !agreed).map(({ id }) => id));
}

/**
 * Whether the household closes once member `memberId` is no longer one of its heads, as every other
 * head agreed to delete it.
 */
export async function closesWithout(tx: Transaction, memberId: string) {
  const others = (await headsOf(tx)).filter(({ id }) => id !== memberId);
  return others.length > 0 && others.every(({ agreed }) => agreed);
}

/**
 * Cancels the household's deletion, if one has started: no head agrees to it any more. Returns
 * whether one had.
 */
export async function cancelDeletion(tx: Transaction) {
  const agreed = await tx
    .update(members)
    .set({ agreedToDelete: false })
    .where(eq(members.agreedToDelete, true))
    .returning({ id: members.id });
  return agreed.length > 0;
}

/** How long a household is kept once it is closed (ADR-0012 §6, ADR-0018 §2, clarifications). */
const kept = Temporal.Duration.from({ hours: 14 * 24 });

/** When a household closed, and how its days until it is deleted stood still, or do. */
interface Closing {
  closedAt: Date;
  /** Since when they stand still, as last noted; null if they run. */
  stoppedAt: Date | null;
  /** For how many seconds they stood still before. */
  stoodStill: number;
}

/** When the household closed, with how its days stand; null if it is open. */
export async function closingOf(tx: Transaction): Promise<Closing | null> {
  const [row] = await tx
    .select({
      closedAt: households.closedAt,
      stoppedAt: households.deletionStoppedAt,
      stoodStill: households.deletionStoodStill,
    })
    .from(households);
  return row?.closedAt ? { ...row, closedAt: row.closedAt } : null;
}

/** For how many seconds the days of a closed household stood still, if they go on from `now`. */
export const stoodStillAt = ({ stoppedAt, stoodStill }: Closing, now: Temporal.Instant) =>
  stoppedAt
    ? stoodStill + Math.ceil((now.epochMilliseconds - stoppedAt.getTime()) / 1000)
    : stoodStill;

/** When a closed household is deleted, if its days go on from `now`. */
export const deletedAt = (closing: Closing, now: Temporal.Instant) =>
  Temporal.Instant.fromEpochMilliseconds(closing.closedAt.getTime())
    .add(kept)
    .add({ seconds: stoodStillAt(closing, now) });

/** Whether the household is closed. */
export const isClosed = async (tx: Transaction) => (await closingOf(tx)) !== null;

/**
 * Since when the 14 days of a closed household stand still, null if they run (ADR-0012 §6,
 * clarifications): from when every head who agreed to delete it, and so can restore it, was
 * suspended or had left, until one of them can act as head again. Without any such head, they run.
 */
export async function standsStillSince(
  tx: Transaction,
  clock: Clock,
  { stoppedAt, closedAt }: Closing,
): Promise<Date | null> {
  const heads = await tx
    .select({ account: members.accountId, suspendedAt: suspensions.suspendedAt })
    .from(members)
    .leftJoin(
      suspensions,
      and(eq(suspensions.accountId, members.accountId), isNull(suspensions.endedAt)),
    )
    .where(and(eq(members.agreedToDelete, true), isCurrentMember));
  if (heads.length === 0) return null;
  if (stoppedAt === null) {
    const since = heads.map(({ suspendedAt }) => suspendedAt?.getTime());
    if (since.includes(undefined)) return null;
    // A head who left since could restore it until then.
    const [left] = await tx
      .select({ at: max(members.leftAt) })
      .from(members)
      .where(eq(members.role, 'head'));
    const times = [closedAt.getTime(), left?.at?.getTime(), ...since];
    return new Date(Math.max(...times.map((at) => at ?? 0)));
  }
  for (const { account, suspendedAt } of heads) {
    if (account && !suspendedAt && (await hasHeadPowers({ db: tx, clock }, account))) return null;
  }
  return stoppedAt;
}

/** How long after a household closes its members are told (ADR-0035). */
const toldAfter = Temporal.Duration.from({ hours: 24 });

/** What closing a household needs to tell its members. */
export interface TellingContext {
  queue: JobQueue;
}

/**
 * Closes the household: nobody opens it any more, and it is deleted 14 days later (ADR-0018 §2,
 * ADR-0012 §6). A day later its members are told by e-mail, except the member `by` whose action
 * closed it (ADR-0035): each has a job of their own, so one that fails holds back no other, and
 * whether they get it is decided as it runs (`householdClosedEmail`). With `tell` null, nobody is.
 * One closed already keeps the moment it was, and tells nobody again.
 */
export async function closeHousehold(
  tx: Transaction,
  now: Temporal.Instant,
  tell: (TellingContext & { by: string }) | null,
) {
  const closedAt = new Date(now.epochMilliseconds);
  const [closed] = await tx
    .update(households)
    .set({ closedAt })
    .where(isNull(households.closedAt))
    .returning({ id: households.id });
  if (closed && tell) {
    const others = await tx
      .select({ id: members.id })
      .from(members)
      .where(and(isCurrentMember, ne(members.id, tell.by)));
    for (const { id } of others) {
      const job = { household: closed.id, member: id, closedAt: closedAt.toISOString() };
      await queueJob(tell.queue, tx, 'household-closed-email', job, now.add(toldAfter));
    }
  }
  // The clean-up of what the reminders, the morning e-mails' lists and the weekly summaries keep
  // visits it no more (ADR-0012 §1).
  await forgetTold(tx);
  await tx
    .update(members)
    .set({ weekSummaryOf: null, weekSummaryRetryAfter: null })
    .where(isNotNull(members.weekSummaryOf));
  await tx.update(assignments).set({ unlistedOn: null }).where(isNotNull(assignments.unlistedOn));
}
