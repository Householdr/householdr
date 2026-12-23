import { assignments, households, members, occurrences, type Transaction } from '@householdr/db';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { notifyHeadRole, notifyMembershipEnded } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { endMembership } from './end-membership';
import { isCurrentMember } from './former-members';
import { becomeHead } from './head-proposals';
import { isLastHead, successors } from './succession';

/** How a member's own ending of their membership goes. */
interface OwnEnding {
  /**
   * Whether the household's history shows them under their name; not when it closes, which leaves
   * nobody to see it (ADR-0018 §2, clarifications).
   */
  showsName: boolean;
  /** Who the household's last head names head; null leaves it to the rule. */
  successor: string | null;
  /** What they were told leaving does to the household, as `outcomeOf` says it. */
  expected: string;
}

type EndOwnMembershipResult =
  /** `closed` when it closed the household, as nobody with an account was left to head it. */
  | { ok: true; closed?: true }
  /** They aren't in the household any more. */
  | { ok: false; error: 'not-allowed' }
  /** The member the last head named can't become head: not an adult of it with an account. */
  | { ok: false; error: 'successor' }
  /** Leaving does something else to the household than they were told (`outcomeOf`). */
  | { ok: false; error: 'changed' };

/**
 * What leaving does to the household besides ending the membership, for someone who names no one,
 * from who can become head, `candidates`: null unless they are the last head. It `closes`, or the
 * role passes by the rule to the member of this id; empty when neither (ADR-0018 §2, clarification).
 */
export const outcomeOf = (candidates: readonly { id: string }[] | null): string =>
  candidates === null ? '' : (candidates[0]?.id ?? 'closes');

/**
 * Ends the membership of member `memberId` as leaving does (ADR-0005 §4, ADR-0018 §2, with their
 * clarifications), in `tx`, the transaction of the use case that decided they may: they become a
 * former member and leave every plan of a week not yet over. The last head's role passes at that
 * moment, to whoever they named, who is asked later whether they take it on, or else to the adult
 * with an account longest in the household; with none, the household closes. Only its heads are
 * told, in the app, that the membership ended, and an adult they named head that they are
 * (ADR-0014 §2, clarification).
 *
 * `tx` is in that household (`inHousehold`), and its caller has locked none of the household's rows
 * before, as this takes the planning lock first and then the member's row (`planningOf`). A refusal
 * has changed nothing.
 */
export async function endOwnMembership(
  tx: Transaction,
  { householdId, clock }: { householdId: string; clock: Clock },
  memberId: string,
  { showsName, successor, expected }: OwnEnding,
): Promise<EndOwnMembershipResult> {
  // Locked, as drafting locks it: leaving changes plans.
  const planning = await planningOf(tx, { lock: true });
  // Their role as it is now: another head leaving a moment ago may have passed theirs to them.
  const [self] = await tx
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(and(eq(members.id, memberId), isCurrentMember))
    .for('update');
  if (!self) return { ok: false, error: 'not-allowed' };
  // The role passes as they leave (ADR-0018 §2, clarification).
  let next: { id: string; named: boolean } | null = null;
  let closes = false;
  const candidates = (await isLastHead(tx, self))
    ? await successors(tx, { suspended: 'if nobody else' })
    : null;
  const named = successor === null ? undefined : candidates?.find(({ id }) => id === successor);
  if (named) next = { id: named.id, named: true };
  else {
    const [longest] = candidates ?? [];
    if (longest && successor !== null) return { ok: false, error: 'successor' };
    // Others may have joined or left since they were told.
    if (outcomeOf(candidates) !== expected) return { ok: false, error: 'changed' };
    if (longest) next = { id: longest.id, named: false };
    else closes = candidates !== null;
  }
  const now = clock.now();
  await endMembership(tx, { householdId, planning, now }, self.id, {
    showsName: showsName && !closes,
  });
  if (closes) {
    await closeHousehold(tx, now);
    return { ok: true, closed: true };
  }
  if (next) await becomeHead(tx, next.id, { named: next.named });
  // To the heads it has now, the one who just took the role included.
  await notifyMembershipEnded(tx, { householdId, at: now }, self.id);
  // Only one they named is asked, so told (ADR-0014 §2, clarification).
  if (next?.named) {
    await notifyHeadRole(tx, { householdId, at: now }, { kind: 'head.named', member: next.id });
  }
  return { ok: true };
}

/**
 * Closes the household: nobody opens it any more, and it is deleted 14 days later (ADR-0018 §2). One
 * closed already keeps the moment it was.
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
