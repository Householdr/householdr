import { assignments, households, members, occurrences, type Transaction } from '@householdr/db';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { isCurrentMember } from './former-members';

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

/** Whether the household is closed. */
export async function isClosed(tx: Transaction) {
  const [closed] = await tx
    .select({ id: households.id })
    .from(households)
    .where(isNotNull(households.closedAt));
  return closed !== undefined;
}

/**
 * Closes the household: nobody opens it any more, and it is deleted 14 days later (ADR-0018 §2,
 * ADR-0012 §6). One closed already keeps the moment it was.
 */
export async function closeHousehold(tx: Transaction, now: Temporal.Instant) {
  await tx
    .update(households)
    .set({ closedAt: new Date(now.epochMilliseconds) })
    .where(isNull(households.closedAt));
  // The clean-up of what the morning e-mails' lists keep visits it no more (ADR-0012 §1).
  await tx.update(occurrences).set({ listedFor: null }).where(isNotNull(occurrences.listedFor));
  await tx.update(assignments).set({ unlistedOn: null }).where(isNotNull(assignments.unlistedOn));
}
