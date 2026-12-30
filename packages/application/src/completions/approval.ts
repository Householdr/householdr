import {
  announceChange,
  completionCredits,
  completions,
  inHousehold,
  ledgerEntries,
  members,
  plans,
  type Transaction,
} from '@householdr/db';
import { can, type Member } from '@householdr/domain';
import { and, eq, exists, inArray, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/context';
import { membersOf } from './completion-week';

const id = v.pipe(v.string(), v.uuid());

/**
 * Approves what waits for approval of a member or in a completion, however long ago it was done
 * (ADR-0006 §4, clarification). It counts in its own week's settlement, or in the next one if that
 * was posted already (ADR-0002 §1), at the points stored when it was done. Returns how many credits
 * waited. The transaction must hold the household's planning lock.
 */
async function approveWaiting(
  tx: Transaction,
  of: { member: string } | { completion: string; members: readonly string[] },
) {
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
  return waiting.length;
}

/**
 * Ends approval of what member `member` does, and approves what still waits (ADR-0006 §4,
 * clarification): when a head turns it off, and before they become an adult, leave or are removed.
 * Returns how many credits waited. The transaction must hold the household's planning lock.
 */
export async function endApproval(tx: Transaction, member: string) {
  await tx.update(members).set({ needsApproval: false }).where(eq(members.id, member));
  return approveWaiting(tx, { member });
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
 * from then on; turning it off approves what waits, which open pages hear of (ADR-0019 §1,
 * clarification). It is set to what the head asks for, so it needs no version. The activity log
 * shows that it changed (ADR-0018 §5).
 */
export async function setApproval(
  context: HouseholdContext,
  input: { member: unknown; on: unknown },
): Promise<SetApprovalResult> {
  const { member: memberId, on } = input;
  if (!v.is(id, memberId)) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<SetApprovalResult> => {
    // It holds the planning lock, so nothing is done or settled meanwhile.
    const held = await holdHousehold(tx, context);
    const log = changeLog(tx, context, held);
    const [member] = await membersOf(tx, [memberId]);
    if (!member || !held.planning.firstWeek) return { ok: false, error: 'not-found' };
    if (!can(held.actor, { action: 'approval.configure', member })) {
      return { ok: false, error: 'not-allowed' };
    }
    if (!v.is(v.boolean(), on)) return { ok: false, error: 'invalid' };
    if (member.needsApproval === on) return { ok: true };
    if (on) await tx.update(members).set({ needsApproval: on }).where(eq(members.id, memberId));
    else if ((await endApproval(tx, memberId)) > 0) {
      await announceChange(tx, 'completion', context.member.id);
    }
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
  | { ok: false; error: 'not-allowed' };

/**
 * Approves, for head `actor`, what waits of completion `completion`, for each child it credits, and
 * says how many that were (ADR-0006 §4). Open pages hear of it when any waited (ADR-0019 §1,
 * clarification). Its caller holds the household's planning lock.
 */
export async function approveCredits(
  tx: Transaction,
  actor: Member,
  completion: string,
): Promise<{ ok: true; count: number } | { ok: false; error: 'not-found' | 'not-allowed' }> {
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
  ).filter((member) => can(actor, { action: 'completion.approve', member }));
  if (children.length === 0) return { ok: false, error: 'not-allowed' };
  const ids = children.map((child) => child.id);
  const count = await approveWaiting(tx, { completion, members: ids });
  if (count > 0) await announceChange(tx, 'completion', actor.id);
  return { ok: true, count };
}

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
      const { actor } = await holdHousehold(tx, context);
      const approved = await approveCredits(tx, actor, completion);
      return approved.ok ? { ok: true } : approved;
    },
  );
}
