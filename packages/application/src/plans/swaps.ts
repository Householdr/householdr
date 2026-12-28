import {
  activityLog,
  announceChange,
  assignments,
  inHousehold,
  members,
  nextVersion,
  occurrences,
  plans,
  swaps,
  tasks,
  type Transaction,
} from '@householdr/db';
import { can, householdDate, swapEffect, wholePoints, type Member } from '@householdr/domain';
import { and, eq, getTableColumns, gt, inArray, or, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { isCurrentMember } from '../households/former-members';
import type { HouseholdContext } from '../households/membership';
import { balancesOf } from '../ledger/balances';
import { householdBurdens } from '../burdens/household-burdens';
import { notify } from '../notifications/notify';
import { rulesAgainst } from '../tasks/rules-against';
import { planningOf } from './planning';

const id = v.pipe(v.string(), v.uuid());

/** What proposing sends (CODE-12): whose occurrence, which, to whom, and theirs in return, if any. */
const proposeInput = v.object({
  from: id,
  give: id,
  to: id,
  take: v.optional(id),
});

/** What answering sends (CODE-12). */
const answerInput = v.object({ swap: id, accept: v.boolean() });

/** What withdrawing sends (CODE-12). */
const withdrawInput = v.object({ swap: id });

/** Member `memberId` of the household, as permissions see them, if there is one. */
async function memberOf(tx: Transaction, memberId: string): Promise<Member | undefined> {
  const [row] = await tx
    .select({ id: members.id, role: members.role, accountId: members.accountId })
    .from(members)
    // Only someone still in the household swaps (ADR-0005 §4).
    .where(and(eq(members.id, memberId), isCurrentMember));
  return (
    row && { id: row.id, role: row.role, hasAccount: row.accountId !== null, twoFactor: false }
  );
}

/**
 * Assignments `ids` as a swap needs them: whose they are, whether their occurrence is still open,
 * whether their plan is published and its week not over at `today`, the week, and their task's
 * minutes.
 */
async function swappable(tx: Transaction, ids: string[], today: Temporal.PlainDate) {
  const rows = await tx
    .select({
      id: assignments.id,
      planId: assignments.planId,
      memberId: assignments.memberId,
      open: occurrences.status,
      planStatus: plans.status,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
      duration: tasks.duration,
      taskId: tasks.id,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(inArray(assignments.id, ids));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        ...row,
        live:
          row.open === 'open' &&
          row.planStatus === 'published' &&
          Temporal.PlainDate.compare(today, Temporal.PlainDate.from(row.weekEnd)) < 0,
      },
    ]),
  );
}

/** Logs a head acting on a swap for a profile without an account (ADR-0002 §5, clarification). */
async function logForProfile(
  tx: Transaction,
  context: HouseholdContext,
  action: 'swap.proposed' | 'swap.answered' | 'swap.withdrawn',
  subject: Member,
) {
  if (subject.id === context.member.id || subject.hasAccount) return;
  await tx.insert(activityLog).values({
    householdId: context.householdId,
    at: new Date(context.clock.now().epochMilliseconds),
    actorId: context.member.id,
    action,
    subjectId: subject.id,
  });
}

type ProposeSwapResult =
  | { ok: true; swapId: string }
  /** Only the member, or a head for a profile without an account (ADR-0002 §5, clarification). */
  | { ok: false; error: 'not-allowed' }
  /** Not the ids of a proposal, or a swap with oneself. */
  | { ok: false; error: 'invalid' }
  /** No such member or assignment in the household, or not theirs. */
  | { ok: false; error: 'not-found' }
  /** Done, or in a plan that isn't published or whose week is over. */
  | { ok: false; error: 'not-swappable' }
  /** The rules of the task asked for keep it from the proposer, whom only this tells. */
  | { ok: false; error: 'not-for-them' }
  /** It is offered in a swap that waits for an answer already, to someone else or for something else. */
  | { ok: false; error: 'already-proposed' };

/**
 * Proposes a swap (ADR-0002 §5): an open occurrence of member `from`'s, in a published plan whose
 * week isn't over, to member `to`, for an open occurrence of theirs in the same plan (a trade) or
 * nothing (a hand-off). `to` accepts or declines it, and is told (ADR-0014 §2, clarification). A
 * head proposing for a profile without an account is logged (ADR-0018 §5). It holds the
 * household's planning lock, as leaving does, so that a member leaving at the same moment leaves
 * first and isn't offered a swap that would wait for them (ADR-0019 §6). It refuses a task whose
 * rules keep it from the proposer. The same offer sent twice, as by a second press of its button, is
 * one offer. When they keep `give` from `to`, it says nothing: only heads see
 * constraints, so `to` learns that themselves when they accept (ADR-0002 §5, clarification).
 */
export async function proposeSwap(
  context: HouseholdContext,
  input: unknown,
): Promise<ProposeSwapResult> {
  const parsed = v.safeParse(proposeInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { from, give, to, take } = parsed.output;
  if (from === to) return { ok: false, error: 'invalid' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<ProposeSwapResult> => {
    // Before reading who is still a member: a leave in progress ends first (`endMembership`).
    const { calendar } = await planningOf(tx, { lock: true });
    const proposer = await memberOf(tx, from);
    const other = await memberOf(tx, to);
    if (!proposer || !other) return { ok: false, error: 'not-found' };
    if (!can(context.member, { action: 'swaps.act', member: proposer })) {
      return { ok: false, error: 'not-allowed' };
    }
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const found = await swappable(tx, take ? [give, take] : [give], today);
    const given = found.get(give);
    const taken = take ? found.get(take) : undefined;
    if (!given || given.memberId !== from) return { ok: false, error: 'not-found' };
    if (take && (!taken || taken.memberId !== to)) return { ok: false, error: 'not-found' };
    if (!given.live || (taken && (!taken.live || taken.planId !== given.planId))) {
      return { ok: false, error: 'not-swappable' };
    }
    if (taken && (await rulesAgainst(tx))(taken.taskId, from, taken.weekStart)) {
      return { ok: false, error: 'not-for-them' };
    }
    const [added] = await tx
      .insert(swaps)
      .values({
        householdId: context.householdId,
        fromMember: from,
        toMember: to,
        give,
        take: take ?? null,
        proposedAt: new Date(context.clock.now().epochMilliseconds),
      })
      .onConflictDoNothing()
      .returning({ id: swaps.id });
    if (!added) {
      const [waiting] = await tx
        .select({ id: swaps.id, to: swaps.toMember, take: swaps.take })
        .from(swaps)
        .where(and(eq(swaps.give, give), eq(swaps.status, 'pending')));
      return waiting?.to === to && waiting.take === (take ?? null)
        ? { ok: true, swapId: waiting.id }
        : { ok: false, error: 'already-proposed' };
    }
    await notify(tx, context.householdId, context.clock.now(), context.member.id, {
      event: { kind: 'swap.proposed', to },
      week: Temporal.PlainDate.from(given.weekStart),
      swap: added.id,
    });
    await logForProfile(tx, context, 'swap.proposed', proposer);
    return { ok: true, swapId: added.id };
  });
}

/** Swap `swapId`, if it waits for an answer, held until `tx` ends so that only one thing ends it. */
async function waitingSwap(tx: Transaction, swapId: string) {
  const [swap] = await tx
    .select()
    .from(swaps)
    .where(and(eq(swaps.id, swapId), eq(swaps.status, 'pending')))
    .for('update');
  return swap;
}

type AnswerSwapResult =
  | { ok: true }
  /** Only the member it is proposed to, or a head for a profile without an account. */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid' }
  /** No swap waiting for an answer with that id in the household: answered or withdrawn already, say. */
  | { ok: false; error: 'not-found' }
  /**
   * The rules of the task offered keep it from the member it is proposed to, whom only this tells.
   * The swap still waits, to be declined.
   */
  | { ok: false; error: 'not-for-them' }
  /** It can no longer go through, never why: it is void now. */
  | { ok: false; error: 'gone' };

/**
 * Accepts or declines a swap proposed to a member (ADR-0002 §5), and tells its proposer (ADR-0014
 * §2, clarification). Accepting reassigns the occurrences, each to its new member at their own
 * cost, with the reason "swapped"; what each owes doesn't change, as it follows the allocation. One
 * that can no longer go through, as an occurrence in it was done, moved or its week ended, becomes
 * void instead, as does any other waiting swap with an occurrence that accepting moved; each tells
 * its proposer that it no longer applies, never why (ADR-0019 §6; ADR-0014 §2, clarification),
 * unless it only lapsed with its week or its plan: nothing in it changed, so it tells nobody. A
 * head answering for a profile without an account is logged (ADR-0018 §5).
 *
 * A task's rules count too, and only heads see constraints (ADR-0002 §5, clarification). When they
 * keep `give` from the member accepting, that member is told and nothing changes, so the proposer
 * sees a swap nobody answered yet. When they keep `take` from the proposer, set since the offer, the
 * swap becomes void as for any other reason, so the member accepting can't tell which it was.
 */
export async function answerSwap(
  context: HouseholdContext,
  input: unknown,
): Promise<AnswerSwapResult> {
  const parsed = v.safeParse(answerInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { swap: swapId, accept } = parsed.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<AnswerSwapResult> => {
    // Before the swap and its members, as leaving locks them, so the two never deadlock.
    const { calendar } = await planningOf(tx, { lock: true });
    const swap = await waitingSwap(tx, swapId);
    if (!swap) return { ok: false, error: 'not-found' };
    const answerer = await memberOf(tx, swap.toMember);
    if (!answerer || !can(context.member, { action: 'swaps.act', member: answerer })) {
      return { ok: false, error: 'not-allowed' };
    }
    const now = context.clock.now();
    const at = new Date(now.epochMilliseconds);
    const answered = (status: 'accepted' | 'declined' | 'void') =>
      tx.update(swaps).set({ status, answeredAt: at }).where(eq(swaps.id, swap.id));
    /**
     * Tells the proposer of `answering`, this swap unless another, that it was answered, and gave
     * them `given`, if anything.
     */
    const tell = async (
      kind: 'swap.accepted' | 'swap.declined' | 'swap.closed',
      answering: { id: string; give: string; fromMember: string } = swap,
      given: readonly string[] = [],
    ) => {
      const [plan] = await tx
        .select({ weekStart: plans.weekStart })
        .from(assignments)
        .innerJoin(plans, eq(plans.id, assignments.planId))
        .where(eq(assignments.id, answering.give));
      if (!plan) throw new Error('A swap’s occurrence without its plan.');
      await notify(tx, context.householdId, now, context.member.id, {
        event: { kind, from: answering.fromMember },
        week: Temporal.PlainDate.from(plan.weekStart),
        swap: answering.id,
        given,
      });
    };
    if (!accept) {
      await answered('declined');
      await tell('swap.declined');
      await logForProfile(tx, context, 'swap.answered', answerer);
      return { ok: true };
    }
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const found = await swappable(tx, swap.take ? [swap.give, swap.take] : [swap.give], today);
    const given = found.get(swap.give);
    const taken = swap.take ? found.get(swap.take) : undefined;
    const still =
      given?.live === true &&
      given.memberId === swap.fromMember &&
      (swap.take === null || (taken?.live === true && taken.memberId === swap.toMember));
    if (!still) {
      await answered('void');
      // Its proposer is told only when one of its occurrences changed since: done, moved or gone
      // (ADR-0014 §2, clarification). One that lapsed as its week ended or its plan settled closes
      // silently: nothing in it changed.
      const changed = (row: typeof given, member: string) =>
        row === undefined || row.open === 'done' || row.memberId !== member;
      if (
        changed(given, swap.fromMember) ||
        (swap.take !== null && changed(taken, swap.toMember))
      ) {
        await tell('swap.closed');
      }
      return { ok: false, error: 'gone' };
    }
    const againstRule = await rulesAgainst(tx);
    if (againstRule(given.taskId, swap.toMember, given.weekStart)) {
      return { ok: false, error: 'not-for-them' };
    }
    if (taken && againstRule(taken.taskId, swap.fromMember, taken.weekStart)) {
      await answered('void');
      await tell('swap.closed');
      return { ok: false, error: 'gone' };
    }
    // Each at their own cost: their own burden (ADR-0003 §1).
    const burdenOf = await householdBurdens(tx, today);
    const reassign = (assignment: string, member: string, cost: number) =>
      tx
        .update(assignments)
        .set({
          memberId: member,
          cost,
          // What it cost before the first swap stays what the week charges (ADR-0002 §5).
          chargedCost: sql`coalesce(${assignments.chargedCost}, ${assignments.cost})`,
          reason: 'swapped',
          unlistedOn: null,
          version: nextVersion(assignments),
        })
        .where(eq(assignments.id, assignment));
    await reassign(
      swap.give,
      swap.toMember,
      given.duration * burdenOf(given.taskId, swap.toMember),
    );
    if (swap.take && taken) {
      await reassign(
        swap.take,
        swap.fromMember,
        taken.duration * burdenOf(taken.taskId, swap.fromMember),
      );
    }
    await answered('accepted');
    await tell('swap.accepted', swap, swap.take ? [swap.take] : []);
    // Another swap with either occurrence in it can no longer go through.
    const moved = swap.take ? [swap.give, swap.take] : [swap.give];
    const closed = await tx
      .update(swaps)
      .set({ status: 'void', answeredAt: at })
      .where(
        and(
          eq(swaps.status, 'pending'),
          or(inArray(swaps.give, moved), inArray(swaps.take, moved)),
        ),
      )
      .returning({ id: swaps.id, give: swaps.give, fromMember: swaps.fromMember });
    for (const other of closed) await tell('swap.closed', other);
    // Only now does the plan change: a swap offered, declined or closed is between two members
    // (ADR-0019 §1, clarification).
    await announceChange(tx, 'plan', context.member.id);
    await logForProfile(tx, context, 'swap.answered', answerer);
    return { ok: true };
  });
}

type WithdrawSwapResult =
  | { ok: true }
  /** Only the member who proposed it, or a head for a profile without an account. */
  | { ok: false; error: 'not-allowed' }
  | { ok: false; error: 'invalid' }
  /** No swap waiting for an answer with that id in the household: answered already, say. */
  | { ok: false; error: 'not-found' };

/**
 * Withdraws a swap nobody answered yet (ADR-0002 §5, clarification): it is void, as one that no
 * longer applies, which the notification of the member it was proposed to then says. Nobody is told
 * anew. A head withdrawing it for a profile without an account is logged (ADR-0018 §5). It locks
 * what answering locks, in the same order, so of the two only the first counts (ADR-0019 §6).
 */
export async function withdrawSwap(
  context: HouseholdContext,
  input: unknown,
): Promise<WithdrawSwapResult> {
  const parsed = v.safeParse(withdrawInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<WithdrawSwapResult> => {
    await planningOf(tx, { lock: true });
    const swap = await waitingSwap(tx, parsed.output.swap);
    if (!swap) return { ok: false, error: 'not-found' };
    const proposer = await memberOf(tx, swap.fromMember);
    if (!proposer || !can(context.member, { action: 'swaps.act', member: proposer })) {
      return { ok: false, error: 'not-allowed' };
    }
    await tx
      .update(swaps)
      .set({ status: 'void', answeredAt: new Date(context.clock.now().epochMilliseconds) })
      .where(eq(swaps.id, swap.id));
    await logForProfile(tx, context, 'swap.withdrawn', proposer);
    return { ok: true };
  });
}

/** A swap waiting for an answer, as the plan's page shows it. */
export interface PendingSwap {
  id: string;
  from: { id: string; name: string };
  to: { id: string; name: string };
  /** The occurrences, by their assignments' ids. */
  give: string;
  take: string | null;
  /**
   * The balance of the member viewing now, and once they do what they then have, in whole points
   * (ADR-0002 §5, clarification); none for a head who is only acting for a profile in it. Never
   * the other's: with the minutes, it would tell how hard they find a task (ADR-0003 §5).
   */
  balance: { now: number; after: number } | null;
  /** Whether the member viewing may answer it: the member it is proposed to, or a head for them. */
  mayAnswer: boolean;
  /** Whether they may withdraw it: the member who proposed it, or a head for them. */
  mayWithdraw: boolean;
}

/**
 * The swaps waiting for an answer that the member viewing is in, or may act in for a profile
 * without an account, but not once their week is over, on `today` (ADR-0002 §5, clarification), with
 * what accepting would do to their own balance: what they have now at the cost stored with it, as
 * doing it credits them, and what they would get at their own burden as of `today`, as accepting
 * stores it.
 */
export async function pendingSwaps(
  tx: Transaction,
  viewer: Member,
  today: Temporal.PlainDate,
): Promise<PendingSwap[]> {
  const rows = await tx
    .select(getTableColumns(swaps))
    .from(swaps)
    .innerJoin(assignments, eq(assignments.id, swaps.give))
    .innerJoin(plans, eq(plans.id, assignments.planId))
    // Both its occurrences are in one plan.
    .where(and(eq(swaps.status, 'pending'), gt(plans.weekEnd, today.toString())));
  if (rows.length === 0) return [];
  const people = new Map(
    (
      await tx
        .select({
          id: members.id,
          name: members.name,
          role: members.role,
          accountId: members.accountId,
        })
        .from(members)
    ).map((row) => [row.id, row]),
  );
  const asMember = (memberId: string): Member | undefined => {
    const row = people.get(memberId);
    return (
      row && { id: row.id, role: row.role, hasAccount: row.accountId !== null, twoFactor: false }
    );
  };
  const work = new Map(
    (
      await tx
        .select({
          id: assignments.id,
          memberId: assignments.memberId,
          cost: assignments.cost,
          duration: tasks.duration,
          taskId: tasks.id,
        })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(
          inArray(
            assignments.id,
            rows.flatMap((row) => (row.take ? [row.give, row.take] : [row.give])),
          ),
        )
    ).map((row) => [row.id, row]),
  );
  const now = (await balancesOf(tx)).get(viewer.id) ?? 0;
  const burdenOf = await householdBurdens(tx, today);
  /** What an assignment costs the member viewing, in points; nothing for none. */
  const costOf = (assignment: string | null) => {
    const row = assignment === null ? undefined : work.get(assignment);
    if (!row) return 0;
    if (row.memberId === viewer.id && row.cost !== null) return row.cost;
    return row.duration * burdenOf(row.taskId, viewer.id);
  };
  /** What the swap makes of the balance of the member viewing, if they are in it. */
  const balanceIn = (row: (typeof rows)[number]) => {
    if (viewer.id !== row.fromMember && viewer.id !== row.toMember) return null;
    const [given, taken] =
      viewer.id === row.fromMember ? [row.give, row.take] : [row.take, row.give];
    const after = now + swapEffect({ gives: costOf(given), gets: costOf(taken) });
    return { now: wholePoints(now), after: wholePoints(after) };
  };
  return rows.flatMap((row) => {
    const from = asMember(row.fromMember);
    const to = asMember(row.toMember);
    if (!from || !to) return [];
    const mayAnswer = can(viewer, { action: 'swaps.act', member: to });
    const mayWithdraw = can(viewer, { action: 'swaps.act', member: from });
    if (!mayAnswer && !mayWithdraw) return [];
    return [
      {
        id: row.id,
        from: { id: from.id, name: people.get(from.id)?.name ?? '' },
        to: { id: to.id, name: people.get(to.id)?.name ?? '' },
        give: row.give,
        take: row.take,
        balance: balanceIn(row),
        mayAnswer,
        mayWithdraw,
      },
    ];
  });
}
