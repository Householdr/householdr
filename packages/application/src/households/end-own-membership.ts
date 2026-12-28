import { members, type Transaction } from '@householdr/db';
import type { Role } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { notifyHeadRole, notifyMembershipEnded } from '../notifications/notify';
import { planningOf } from '../plans/planning';
import type { Clock, Flags } from '../ports';
import { closeHousehold, closesWithout, isClosed, type TellingContext } from './closing';
import { endMembership } from './end-membership';
import { isCurrentMember } from './former-members';
import { becomeHead } from './head-proposals';
import { isLastHead, successors } from './succession';

/** How a member's own ending of their membership goes. */
interface OwnEnding {
  /**
   * Whether the household's history shows them under their name; not when it closes for good, which
   * leaves nobody to see it (ADR-0018 §2, clarifications).
   */
  showsName: boolean;
  /** Who the household's last head names head; null leaves it to the rule. */
  successor: string | null;
  /** What they were told leaving does to the household, as `leavingOutcome` says it. */
  expected: string;
}

type EndOwnMembershipResult =
  /**
   * `closed` when it closed the household, as nobody with an account was left to head it, or every
   * other head had agreed to delete it.
   */
  | { ok: true; closed?: true }
  /** They aren't in the household any more. */
  | { ok: false; error: 'not-allowed' }
  /** The member the last head named can't become head: not an adult of it with an account. */
  | { ok: false; error: 'successor' }
  /** Leaving does something else to the household than they were told (`leavingOutcome`). */
  | { ok: false; error: 'changed' };

/**
 * What leaving does to the household besides ending the membership of `self`, for someone who names
 * no one. It `closes` for good, as nobody is left to head it; it closes as every other head
 * `agreed` to delete it, who can restore it; or the last head's role passes by the rule to the
 * member of this id. Empty when none of these, as in a household that is closed already (ADR-0018
 * §2, ADR-0012 §6, clarifications). With it, for the last head, who can become head, longest in the
 * household first.
 */
export async function leavingOutcome(tx: Transaction, self: { id: string; role: Role }) {
  if (await isClosed(tx)) return { outcome: '', candidates: null };
  if (await isLastHead(tx, self)) {
    const candidates = await successors(tx, { suspended: 'if nobody else' });
    return { outcome: candidates[0]?.id ?? 'closes', candidates };
  }
  return { outcome: (await closesWithout(tx, self.id)) ? 'agreed' : '', candidates: null };
}

/**
 * Ends the membership of member `memberId` as leaving does (ADR-0005 §4, ADR-0018 §2, with their
 * clarifications), in `tx`, the transaction of the use case that decided they may: they become a
 * former member and leave every plan of a week not yet over. The last head's role passes at that
 * moment, to whoever they named, who is asked later whether they take it on, or else to the adult
 * with an account longest in the household; with none, the household closes. It also closes when
 * every other head agreed to delete it (ADR-0012 §6, clarification). In one closed already, only the
 * membership ends. Only its heads are told, in the app, that the membership ended, and an adult they
 * named head that they are (ADR-0014 §2, clarification); of a household that closes, its other
 * members a day later, not by whom (ADR-0035).
 *
 * `tx` is in that household (`inHousehold`), and its caller has locked none of the household's rows
 * before, as this takes the planning lock first and then the member's row (`planningOf`). A refusal
 * has changed nothing.
 */
export async function endOwnMembership(
  tx: Transaction,
  {
    householdId,
    clock,
    queue,
    flags,
  }: { householdId: string; clock: Clock; flags?: Flags | undefined } & TellingContext,
  memberId: string,
  { showsName, successor, expected }: OwnEnding,
): Promise<EndOwnMembershipResult> {
  // Locked, as drafting locks it: leaving changes plans.
  const planning = await planningOf(tx, { lock: true, flags });
  // Their role as it is now: another head leaving a moment ago may have passed theirs to them.
  const [self] = await tx
    .select({ id: members.id, role: members.role })
    .from(members)
    .where(and(eq(members.id, memberId), isCurrentMember))
    .for('update');
  if (!self) return { ok: false, error: 'not-allowed' };
  // The role passes as they leave (ADR-0018 §2, clarification).
  let next: { id: string; named: boolean } | null = null;
  const { outcome, candidates } = await leavingOutcome(tx, self);
  const named = successor === null ? undefined : candidates?.find(({ id }) => id === successor);
  if (named) next = { id: named.id, named: true };
  else {
    const [longest] = candidates ?? [];
    if (longest && successor !== null) return { ok: false, error: 'successor' };
    // Others may have joined or left since they were told.
    if (outcome !== expected) return { ok: false, error: 'changed' };
    if (longest) next = { id: longest.id, named: false };
  }
  const now = clock.now();
  await endMembership(tx, { householdId, planning, now }, self.id, {
    showsName: showsName && outcome !== 'closes',
  });
  const closed = outcome === 'closes' || outcome === 'agreed';
  // In one closed already, this clears what closing clears, and keeps the moment it closed.
  if (closed || (await isClosed(tx))) await closeHousehold(tx, now, { queue, by: self.id });
  if (outcome === 'closes') return { ok: true, closed: true };
  if (next) await becomeHead(tx, next.id, { named: next.named });
  // To the heads it has now, the one who just took the role included.
  await notifyMembershipEnded(tx, { householdId, at: now }, self.id);
  // Only one they named is asked, so told (ADR-0014 §2, clarification).
  if (next?.named) {
    await notifyHeadRole(tx, { householdId, at: now }, { kind: 'head.named', member: next.id });
  }
  return closed ? { ok: true, closed: true } : { ok: true };
}
