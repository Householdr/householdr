import {
  completionCredits,
  completions,
  inHousehold,
  ledgerEntries,
  members,
  plans,
  type Transaction,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { and, eq, exists, gte, inArray, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/context';
import { isCurrentMember } from '../households/former-members';
import { planningOf } from '../plans/planning';
import { membersOf, thisPlanWeek } from './completion-week';

const id = v.pipe(v.string(), v.uuid());

/**
 * Approves what waits for approval of a member or in a completion (ADR-0006 §4, clarification): what
 * was done in this plan week or the one before; anything older never counts. It counts in its own
 * week's settlement, or in the next one if that was posted already (ADR-0002 §1), at the points
 * stored when it was done. The transaction must hold the household's planning lock.
 */
export async function approveWaiting(
  tx: Transaction,
  now: Temporal.Instant,
  of: { member: string } | { completion: string; members: readonly string[] },
) {
  const { start } = await thisPlanWeek(tx, now);
  const settlement = tx
    .select({ id: ledgerEntries.id })
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.kind, 'settlement'), eq(ledgerEntries.week, plans.weekStart)));
  const waiting = await tx
    .select({ id: completionCredits.id, settled: sql<boolean>`${exists(settlement)}` })
    .from(completionCredits)
    .innerJoin(completions, eq(completions.id, completionCredits.completionId))
    .innerJoin(plans, eq(plans.id, completions.planId))
    .where(
      and(
        eq(completionCredits.approval, 'pending'),
        // The week before ends as this one starts.
        gte(plans.weekEnd, start.toString()),
        'member' in of
          ? eq(completionCredits.memberId, of.member)
          : and(
              eq(completionCredits.completionId, of.completion),
              inArray(completionCredits.memberId, [...of.members]),
            ),
      ),
    );
  for (const settled of [true, false]) {
    const ids = waiting.filter((credit) => credit.settled === settled).map((credit) => credit.id);
    if (ids.length === 0) continue;
    await tx
      .update(completionCredits)
      .set({ approval: settled ? 'late' : null })
      .where(inArray(completionCredits.id, ids));
  }
}

type SetApprovalResult =
  | { ok: true }
  /** Not a yes or a no. */
  | { ok: false; error: 'invalid' }
  /** No such member in the household now, or it hasn't started: nothing is done before. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors, and only for a child (ADR-0006 §4). */
  | { ok: false; error: 'not-allowed' };

/**
 * A head turns approval of a child's completions on or off (ADR-0006 §4). It applies to what is done
 * from then on; turning it off approves what waits. It is set to what the head asks for, so it needs
 * no version. The activity log shows that it changed (ADR-0018 §5).
 */
export async function setApproval(
  context: HouseholdContext,
  input: { member: unknown; on: unknown },
): Promise<SetApprovalResult> {
  const { member: memberId, on } = input;
  if (!v.is(id, memberId)) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<SetApprovalResult> => {
    // It holds the planning lock, so nothing is done or settled meanwhile.
    const log = await changeLog(tx, context);
    const [member] = await membersOf(tx, [memberId]);
    if (!member || !(await planningOf(tx)).firstWeek) return { ok: false, error: 'not-found' };
    if (!can(context.member, { action: 'approval.configure', member })) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!v.is(v.boolean(), on)) return { ok: false, error: 'invalid' };
    if (member.needsApproval === on) return { ok: true };
    await tx
      .update(members)
      .set({ needsApproval: on })
      .where(and(eq(members.id, memberId), isCurrentMember));
    if (!on) await approveWaiting(tx, context.clock.now(), { member: memberId });
    await log('approval.changed', memberId);
    return { ok: true };
  });
}

type ApproveCompletionResult =
  /** Approved: now, or before. */
  | { ok: true }
  /** Not a completion's id. */
  | { ok: false; error: 'invalid' }
  /** No such completion: undone meanwhile, or never made. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors, and only what a child did (ADR-0006 §4, clarification). */
  | { ok: false; error: 'not-allowed' }
  /** Done before last week, so it doesn't count any more. */
  | { ok: false; error: 'too-late' };

/**
 * A head approves a completion of a child's (ADR-0006 §4), for each child it credits. Approving it
 * twice changes nothing.
 */
export async function approveCompletion(
  context: HouseholdContext,
  input: { completion: unknown },
): Promise<ApproveCompletionResult> {
  const { completion } = input;
  if (!v.is(id, completion)) return { ok: false, error: 'invalid' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<ApproveCompletionResult> => {
      // As settling and undoing lock it, so it is counted in exactly one settlement.
      await planningOf(tx, { lock: true });
      const credits = await tx
        .select({ member: completionCredits.memberId })
        .from(completionCredits)
        .where(eq(completionCredits.completionId, completion));
      if (credits.length === 0) return { ok: false, error: 'not-found' };
      const children = (
        await membersOf(
          tx,
          credits.map((credit) => credit.member),
        )
      ).filter((member) => can(context.member, { action: 'completion.approve', member }));
      if (children.length === 0) return { ok: false, error: 'not-allowed' };
      const ids = children.map((child) => child.id);
      await approveWaiting(tx, context.clock.now(), { completion, members: ids });
      const [left] = await tx
        .select({ id: completionCredits.id })
        .from(completionCredits)
        .where(
          and(
            eq(completionCredits.completionId, completion),
            inArray(completionCredits.memberId, ids),
            eq(completionCredits.approval, 'pending'),
          ),
        )
        .limit(1);
      return left ? { ok: false, error: 'too-late' } : { ok: true };
    },
  );
}
