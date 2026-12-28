import {
  absences,
  announceChange,
  assignments,
  comparisons,
  completionCredits,
  completions,
  feedback,
  guardianRequests,
  invitations,
  ledgerEntries,
  members,
  nextVersion,
  notifications,
  parentalConsents,
  plans,
  swaps,
  taskConstraints,
  tasks,
  temporaryShares,
  unavailabilities,
  type Transaction,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { endApproval } from '../completions/approval';
import { notify } from '../notifications/notify';
import { unlist } from '../notifications/reminders';
import { redraftOpen } from '../plans/draft-plan';
import type { Planning } from '../plans/planning';
import { reallocateLeaver } from '../plans/reallocate';
import { childrenGuardedBy, dropProfileRequests } from './guardians';
import { dropHeadProposals } from './head-proposals';
import { keepShareChange } from '../shares/share-changes';

/**
 * Tells the proposer of each of `closed`, swaps proposed to a member a head removed, that it no
 * longer applies, in the neutral words of any swap that closes (ADR-0019 §6; ADR-0014 §2,
 * clarification). The member a swap from the removed member was offered to is told nothing new:
 * their entry says it no longer applies. Nor is anyone told of a swap whose week is over by now: it
 * lapsed with it (ADR-0002 §5, clarification).
 */
async function tellClosed(
  tx: Transaction,
  { householdId, planning, now }: Ending,
  actor: string,
  closed: readonly { id: string; give: string; from: string }[],
) {
  if (closed.length === 0) return;
  const weeks = await tx
    .select({ id: assignments.id, weekStart: plans.weekStart })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .where(
      and(
        inArray(
          assignments.id,
          closed.map(({ give }) => give),
        ),
        gt(plans.weekEnd, householdDate(now, planning.calendar.timeZone).toString()),
      ),
    );
  const weekOf = new Map(weeks.map(({ id, weekStart }) => [id, weekStart]));
  for (const swap of closed) {
    const weekStart = weekOf.get(swap.give);
    if (weekStart === undefined) continue;
    await notify(tx, householdId, now, actor, {
      event: { kind: 'swap.closed', from: swap.from },
      week: Temporal.PlainDate.from(weekStart),
      swap: swap.id,
    });
  }
}

/** When a membership ends, and in which household. */
interface Ending {
  householdId: string;
  planning: Planning;
  now: Temporal.Instant;
}

/**
 * Ends member `memberId`'s membership at `now`, at once (ADR-0005 §4, clarifications): they become
 * a former member, without an account or a share of their own, shown as "Former member" unless
 * `showsName`; which account it was is kept for that account alone (ADR-0018 §2, clarification).
 * They leave every plan of a week not yet over: their open occurrences in a published one go to
 * others, or are left unassigned, and a draft is drafted again without them. Every swap waiting for
 * an answer that they proposed, or that was proposed to them, is void: it can no longer go through,
 * and nobody is asked to answer for someone who left (ADR-0019 §6). Their fair portion of this week
 * counts up to now. Whoever gets an occurrence of theirs is told only if head `removedBy` removed
 * them. What a child did that still waits for a head's approval is approved (ADR-0006 §4,
 * clarification). Their comparison answers, invitation link, proposals as head and task
 * constraints go (ADR-0001 §3, clarification), and their absences, times they couldn't and temporary
 * shares that start after now; the others go once this week is settled, which counts them. A profile
 * with nothing to keep is deleted instead, unless a head removed a child's guardian once the
 * household has started: their record stays, so that the activity log still shows that a head removed
 * them (ADR-0029). Its caller holds the household's planning lock, as drafting does, and decides who may
 * end it.
 */
export async function endMembership(
  tx: Transaction,
  { householdId, planning, now }: Ending,
  memberId: string,
  { showsName, removedBy }: { showsName: boolean; removedBy?: string },
) {
  const keep =
    (await hasHistory(tx, memberId, householdDate(now, planning.calendar.timeZone))) ||
    (removedBy !== undefined &&
      planning.firstWeek !== undefined &&
      (await childrenGuardedBy(tx, memberId)).size > 0);
  const leftAt = new Date(now.epochMilliseconds);
  await keepShare(tx, { householdId, planning, now }, memberId);
  await endApproval(tx, memberId);
  const account = await accountIn(tx, memberId);
  await tx
    .update(members)
    .set({
      leftAt,
      accountId: null,
      // Which account it was, for that account's own pages (ADR-0018 §2, clarification).
      formerAccountId: members.accountId,
      // Whether there was one stays known once that account is gone (ADR-0012 §2, clarification).
      hadAccount: sql`${members.hadAccount} or ${members.accountId} is not null`,
      sharePercent: null,
      showsName,
      namedHead: false,
      agreedToDelete: false,
      remindersEmailAfter: null,
      weekSummaryOf: null,
      weekSummaryRetryAfter: null,
      firstRoundOver: false,
      version: sql`${members.version} + 1`,
    })
    .where(eq(members.id, memberId));
  await unlist(tx, memberId);
  // Silently: whoever proposed them, or was proposed by them, sees it is gone (ADR-0018 §8).
  await dropHeadProposals(tx, memberId);
  const closed = await tx
    .update(swaps)
    .set({ status: 'void', answeredAt: leftAt })
    .where(
      and(
        eq(swaps.status, 'pending'),
        or(eq(swaps.fromMember, memberId), eq(swaps.toMember, memberId)),
      ),
    )
    .returning({ id: swaps.id, give: swaps.give, from: swaps.fromMember, to: swaps.toMember });
  // Leaving, and deleting an account, close them silently: they send other members nothing
  // (ADR-0018 §8; ADR-0014 §2, clarification). A head removing a member isn't leaving.
  if (removedBy !== undefined) {
    await tellClosed(
      tx,
      { householdId, planning, now },
      removedBy,
      closed.filter(({ to }) => to === memberId),
    );
  }
  // Before their work goes to others and the drafts are made again: a task bound only to them would
  // otherwise go to nobody. Each such task is at a new version, so a form a head loaded before is
  // told that the task changed (ADR-0019 §5).
  const constrained = await tx
    .delete(taskConstraints)
    .where(eq(taskConstraints.memberId, memberId))
    .returning({ taskId: taskConstraints.taskId });
  if (constrained.length > 0) {
    await tx
      .update(tasks)
      .set({ version: nextVersion(tasks) })
      .where(
        inArray(
          tasks.id,
          constrained.map(({ taskId }) => taskId),
        ),
      );
  }
  // Leaving tells nobody, not even whoever gets their tasks (ADR-0018 §8); a head removing them
  // tells those, as any re-allocation does (ADR-0014 §2, clarification).
  const telling = removedBy === undefined ? undefined : { householdId, actor: removedBy };
  await reallocateLeaver(tx, { planning, now }, memberId, telling);
  await redraftOpen(tx, { householdId, planning, now });
  // Open pages don't move at the moment someone leaves: it shows when they next load
  // (ADR-0018 §8; ADR-0019 §1, clarification).
  if (removedBy !== undefined) {
    await announceChange(tx, 'plan', removedBy);
    await announceChange(tx, 'draft', removedBy);
  }

  // Burden evidence goes when the member leaves (ADR-0012 §5), as does an invitation link.
  await tx.delete(comparisons).where(eq(comparisons.memberId, memberId));
  await tx.delete(feedback).where(eq(feedback.memberId, memberId));
  await tx.delete(invitations).where(eq(invitations.memberId, memberId));
  // What is asked about a child who leaves, or was asked here by whoever leaves (ADR-0029).
  await dropProfileRequests(tx, memberId);
  if (account !== null) {
    await tx
      .delete(guardianRequests)
      .where(
        and(eq(guardianRequests.householdId, householdId), eq(guardianRequests.askedBy, account)),
      );
  }
  const today = householdDate(now, planning.calendar.timeZone).toString();
  await tx
    .delete(absences)
    .where(and(eq(absences.memberId, memberId), gt(absences.firstDay, today)));
  await tx
    .delete(temporaryShares)
    .where(and(eq(temporaryShares.memberId, memberId), gt(temporaryShares.firstDay, today)));
  await tx
    .delete(unavailabilities)
    .where(and(eq(unavailabilities.memberId, memberId), gte(unavailabilities.startsAt, leftAt)));
  if (keep) return;
  // Without their record, a reminder of their tasks would read as one of the reader's own.
  await tx
    .delete(notifications)
    .where(and(eq(notifications.subjectId, memberId), eq(notifications.kind, 'reminder.due')));
  await tx.delete(members).where(eq(members.id, memberId));
}

/** The account member `memberId` has, if any. */
async function accountIn(tx: Transaction, memberId: string) {
  const [member] = await tx
    .select({ account: members.accountId })
    .from(members)
    .where(eq(members.id, memberId));
  return member?.account ?? null;
}

/**
 * Keeps the share a head had set for member `memberId`, which goes from their record, for settling
 * the weeks up to when they left (ADR-0002 §1, clarification). One set before the household started
 * was on that record alone. The default follows from their role and age, which stay.
 */
async function keepShare(
  tx: Transaction,
  { householdId, planning, now }: Ending,
  memberId: string,
) {
  const [member] = await tx
    .select({ percent: members.sharePercent })
    .from(members)
    .where(eq(members.id, memberId));
  if (!member) throw new Error('No such member.');
  const { percent } = member;
  if (percent === null) return;
  await keepShareChange(tx, planning, now, { householdId, memberId, previous: percent, percent });
}

/**
 * Whether member `memberId` has history to stay in as a former member (ADR-0005 §4,
 * clarification): an occurrence in a published plan, or in a draft whose week is over by `today`,
 * which isn't made again; a published plan of a week begun by `today` that was drafted once they had
 * joined, which the week's settlement counts them in; a completion they did or logged; a ledger
 * entry of theirs, or a correction they made; a consent record; or a one-off task they added.
 */
async function hasHistory(tx: Transaction, memberId: string, today: Temporal.PlainDate) {
  const [member] = await tx
    .select({ joinedAt: members.joinedAt })
    .from(members)
    .where(eq(members.id, memberId));
  if (!member) throw new Error('No such member.');
  const queries = [
    () =>
      tx
        .select({ id: assignments.id })
        .from(assignments)
        .innerJoin(plans, eq(plans.id, assignments.planId))
        .where(
          and(
            eq(assignments.memberId, memberId),
            or(eq(plans.status, 'published'), lte(plans.weekEnd, today.toString())),
          ),
        )
        .limit(1),
    () =>
      tx
        .select({ id: plans.id })
        .from(plans)
        .where(
          and(
            eq(plans.status, 'published'),
            lte(plans.weekStart, today.toString()),
            gte(plans.draftedAt, member.joinedAt),
          ),
        )
        .limit(1),
    () =>
      tx
        .select({ id: completions.id })
        .from(completions)
        .leftJoin(completionCredits, eq(completionCredits.completionId, completions.id))
        .where(or(eq(completions.loggedBy, memberId), eq(completionCredits.memberId, memberId)))
        .limit(1),
    () =>
      tx
        .select({ id: ledgerEntries.id })
        .from(ledgerEntries)
        .where(or(eq(ledgerEntries.memberId, memberId), eq(ledgerEntries.correctedBy, memberId)))
        .limit(1),
    () =>
      tx
        .select({ id: parentalConsents.id })
        .from(parentalConsents)
        .where(eq(parentalConsents.memberId, memberId))
        .limit(1),
    () => tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.addedBy, memberId)).limit(1),
  ];
  for (const query of queries) {
    if ((await query()).length > 0) return true;
  }
  return false;
}
