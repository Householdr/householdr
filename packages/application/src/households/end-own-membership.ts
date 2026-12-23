import { assignments, households, members, occurrences, type Transaction } from '@householdr/db';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { notifyMembershipEnded, notifyNamedHead } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import type { Clock } from '../ports';
import { endMembership } from './end-membership';
import { isCurrentMember } from './former-members';
import { isLastHead, successors } from './succession';

/** How a member's own ending of their membership goes. */
interface OwnEnding {
  /** Whether the household's history shows them under their name (ADR-0018 §2, clarification). */
  showsName: boolean;
  /** Who the household's last head names head; null leaves it to the rule. */
  successor: string | null;
  /**
   * Whether they were warned that it closes the household, as whoever would leave it without an
   * adult with an account is before they leave (ADR-0018 §2).
   */
  warnedItCloses: boolean;
}

type EndOwnMembershipResult =
  /** `closed` when it closed the household, as nobody with an account was left to head it. */
  | { ok: true; closed?: true }
  /** They aren't in the household any more. */
  | { ok: false; error: 'not-allowed' }
  /** The member the last head named can't become head: not an adult of it with an account. */
  | { ok: false; error: 'successor' }
  /** It would close the household, which they weren't warned of. Once they are, it goes through. */
  | { ok: false; error: 'closes' };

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
  { showsName, successor, warnedItCloses }: OwnEnding,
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
  if (await isLastHead(tx, self)) {
    const candidates = await successors(tx);
    const [longest] = candidates;
    // Whoever else could head it may have left since the page was opened (ADR-0018 §2).
    if (!longest && !warnedItCloses) return { ok: false, error: 'closes' };
    const named = successor === null ? null : candidates.find(({ id }) => id === successor);
    if (named === undefined) return { ok: false, error: 'successor' };
    if (named) next = { id: named.id, named: true };
    else if (longest) next = { id: longest.id, named: false };
    else closes = true;
  }
  const now = clock.now();
  await endMembership(tx, { householdId, planning, now }, self.id, { showsName });
  if (closes) {
    await tx.update(households).set({ closedAt: new Date(now.epochMilliseconds) });
    // The clean-up of what the morning e-mails' lists keep visits it no more (ADR-0012 §1).
    await tx.update(occurrences).set({ listedFor: null }).where(isNotNull(occurrences.listedFor));
    await tx.update(assignments).set({ unlistedOn: null }).where(isNotNull(assignments.unlistedOn));
    return { ok: true, closed: true };
  }
  if (next) {
    await tx
      .update(members)
      .set({ role: 'head', namedHead: next.named, version: sql`${members.version} + 1` })
      .where(eq(members.id, next.id));
  }
  // To the heads it has now, the one who just took the role included.
  await notifyMembershipEnded(tx, { householdId, at: now }, self.id);
  // Only one they named is asked, so told (ADR-0014 §2, clarification).
  if (next?.named) await notifyNamedHead(tx, { householdId, at: now }, next.id);
  return { ok: true };
}
