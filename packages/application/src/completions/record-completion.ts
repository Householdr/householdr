import {
  activityLog,
  announceChange,
  completionCredits,
  completions,
  occurrences,
  type Transaction,
} from '@householdr/db';
import {
  can,
  completionCredits as creditsOf,
  householdDate,
  type Member,
  type PlanWeek,
} from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { householdBurdens } from '../burdens/household-burdens';
import type { HouseholdContext } from '../households/context';
import { named, type Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { notifyWaiting } from '../notifications/notify';
import { closeOffersOfDone } from '../plans/close-offers';
import { planNextTime } from '../plans/next-time';
import type { Planning } from '../plans/planning';
import { rulesAgainst } from '../tasks/rules-against';
import { approveCredits } from './approval';
import { creditedMembers } from './completion-week';

// What completing a task of this week, doing one ahead and logging extra work have in common
// (ADR-0006 §4, ADR-0002 §4).

type RecordCompletionResult =
  | { ok: true; completionId: string }
  /**
   * They do what isn't theirs, and its task's rules keep it from these of them. Only whoever logs it
   * for themselves, or may see the rules, is told so.
   */
  | { ok: false; error: 'not-for-them'; members: string[] };

/**
 * Records that `doers` did open `occurrence`, logged by the member of `context`, in this week's
 * published plan `planId`: the week it is done in, which its settlement credits them for (ADR-0002
 * §1). It is `assigned` to a member in the plan of its week, at the cost stored there; done by
 * others, they pick it up. Work `beside` this week's plan, done ahead or extra, is beyond anyone's
 * assignment this week, so its task's rules count for whoever does it, but for its own assignee (§4,
 * clarification). An offer to swap it that waits for an answer closes (§5, clarification).
 * Its caller holds the household's planning lock and the occurrence.
 */
export async function recordCompletion(
  tx: Transaction,
  context: HouseholdContext,
  { planning, now, week }: { planning: Planning; now: Temporal.Instant; week: PlanWeek },
  {
    occurrence,
    planId,
    assigned,
    doers,
    beside = false,
  }: {
    occurrence: { id: string; taskId: string; duration: number };
    planId: string;
    assigned: { member: string; cost: number | null } | undefined;
    doers: readonly (Member & { needsApproval: boolean })[];
    beside?: boolean;
  },
): Promise<RecordCompletionResult> {
  const actor = context.member;
  const { householdId } = context;
  const { calendar } = planning;
  const doerIds = doers.map(({ id }) => id);
  const theirs = assigned !== undefined && doerIds.includes(assigned.member);
  // Done by others than its assignee, it is picked up: their work now (ADR-0006 §3).
  const pickers = assigned === undefined || theirs ? [] : doerIds;
  const seesRules = can(actor, { action: 'household.tasks' });
  const told = (beside && !theirs ? doerIds : pickers).filter(
    (doer) => seesRules || doer === actor.id,
  );
  if (told.length > 0) {
    const againstRule = await rulesAgainst(tx, await onlyMemberOf(tx));
    const members = told.filter((doer) =>
      againstRule(occurrence.taskId, doer, week.start.toString()),
    );
    if (members.length > 0) return { ok: false, error: 'not-for-them', members };
  }

  const at = new Date(now.epochMilliseconds);
  const [completion] = await tx
    .insert(completions)
    .values({
      householdId,
      occurrenceId: occurrence.id,
      planId,
      loggedBy: actor.id,
      at,
    })
    .returning({ id: completions.id });
  if (!completion) throw new Error('No completion was written.');
  // Its assignee at what the plan charges for it, which is always at their own burden, and anyone
  // else at theirs now (ADR-0002 §1, §4, ADR-0003 §4).
  const burdenOf = await householdBurdens(tx, householdDate(now, calendar.timeZone));
  const task = {
    duration: occurrence.duration,
    burden: new Map(doerIds.map((doer) => [doer, burdenOf(occurrence.taskId, doer)])),
  };
  const charged =
    assigned && assigned.cost !== null
      ? { member: assigned.member, points: assigned.cost }
      : undefined;
  const waits = new Set(
    doers
      .filter(
        (member) => member.needsApproval && !can(actor, { action: 'completion.approve', member }),
      )
      .map((member) => member.id),
  );
  await tx.insert(completionCredits).values(
    creditsOf(task, doerIds, charged).map(({ member, points }) => ({
      householdId,
      completionId: completion.id,
      memberId: member,
      points,
      approval: waits.has(member) ? ('pending' as const) : null,
    })),
  );
  await tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.id, occurrence.id));
  await closeOffersOfDone(tx, now, occurrence.id);
  const others = doerIds.filter((doer) => doer !== actor.id);
  // The assignee sees a pick-up in the log, once per member credited (ADR-0018 §5, clarification).
  const entries = [
    ...others.map((subjectId) => ({
      actorId: actor.id,
      action: 'completion.logged' as const,
      subjectId,
    })),
    ...pickers.map((picker) => ({
      actorId: picker,
      action: 'completion.picked-up' as const,
      subjectId: assigned?.member,
    })),
  ];
  if (entries.length > 0) {
    await tx.insert(activityLog).values(entries.map((entry) => ({ householdId, at, ...entry })));
  }
  if (waits.size > 0) {
    await notifyWaiting(tx, { householdId, at: now, actor: actor.id });
  }
  await announceChange(tx, 'completion', actor.id);
  await planNextTime(tx, { householdId, planning, now, actor: actor.id }, occurrence.taskId);
  return { ok: true, completionId: completion.id };
}

type AlreadyDoneResult =
  | { ok: true; completionId: string }
  /** Someone completed it already, as those who did it say (ADR-0019 §6). */
  | { ok: false; error: 'already-done'; doers: Named[] };

/**
 * For an occurrence done already: the same completion sent again, by whoever logged it for the
 * same members, changes nothing (ADR-0008 §7, ADR-0019 §6). A head logging what waits for their
 * approval, for the same members, approves it, as logging it first would have (ADR-0006 §4,
 * clarification). Any other is told who did it.
 */
export async function alreadyDone(
  tx: Transaction,
  occurrenceId: string,
  actor: Member,
  doerIds: readonly string[],
): Promise<AlreadyDoneResult> {
  const [completion] = await tx
    .select({ id: completions.id, loggedBy: completions.loggedBy })
    .from(completions)
    .where(eq(completions.occurrenceId, occurrenceId));
  if (!completion) throw new Error('A done occurrence without its completion.');
  const doers = await creditedMembers(tx, completion.id);
  const same = doers.length === doerIds.length && doers.every((doer) => doerIds.includes(doer.id));
  if (same) {
    const approved = await approveCredits(tx, actor, completion.id);
    if (completion.loggedBy === actor.id || (approved.ok && approved.count > 0)) {
      return { ok: true, completionId: completion.id };
    }
  }
  return { ok: false, error: 'already-done', doers: doers.map(named) };
}
