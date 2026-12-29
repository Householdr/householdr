import {
  activityLog,
  announceChange,
  assignments,
  completionCredits,
  completions,
  inHousehold,
  occurrences,
  plans,
  tasks,
  type Transaction,
} from '@householdr/db';
import {
  can,
  completionCredits as creditsOf,
  householdDate,
  type Member,
} from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/context';
import { householdBurdens } from '../burdens/household-burdens';
import { notifyWaiting } from '../notifications/notify';
import { planNextTime } from '../plans/next-time';
import { planningOf } from '../plans/planning';
import { rulesAgainst } from '../tasks/rules-against';
import { named, type Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { approveCredits } from './approval';
import { creditedMembers, membersOf, thisPlanWeek } from './completion-week';

const id = v.pipe(v.string(), v.uuid());

/** What completing sends (CODE-12): the occurrence, and who did it, the acting member by default. */
const completeInput = v.object({
  occurrence: id,
  doers: v.optional(v.pipe(v.array(id), v.minLength(1), v.maxLength(100))),
});

type CompleteOccurrenceResult =
  | { ok: true; completionId: string }
  /** Not an occurrence's id, or no one who did it. */
  | { ok: false; error: 'invalid' }
  /** No such occurrence in the household, or someone who did it isn't one of its members. */
  | { ok: false; error: 'not-found' }
  /** Only members with an account log completions (ADR-0006 §4, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  /** Closed as missed or away (ADR-0002 §2, ADR-0005 §5): there is nothing left to do. */
  | { ok: false; error: 'closed' }
  /** Its week ended before it was done, and this week's plan doesn't have it (ADR-0006 §4). */
  | { ok: false; error: 'week-over' }
  /**
   * It isn't in this plan week's published plan: only in a draft, or in another week's, such as
   * one it is carried over into, which hasn't begun.
   */
  | { ok: false; error: 'not-this-week' }
  /**
   * They pick it up from someone else, and its task's rules keep it from these of them. Only
   * whoever logs it for themselves, or may see the rules, is told so.
   */
  | { ok: false; error: 'not-for-them'; members: string[] }
  /** Someone completed it already, as those who did it say (ADR-0019 §6). */
  | { ok: false; error: 'already-done'; doers: Named[] };

/**
 * Completes an open occurrence of this plan week's published plan with one tap (ADR-0006 §4): one
 * of the week's own, or one carried over into it from an earlier week. One the next week's plan
 * carries over is still this week's until the next begins (ADR-0002 §2, clarifications); done by
 * then, the next plan shows it done, as no work of its own. By whoever did it, or by any member
 * with an account on their behalf, the completion recording who did it and who logged it. Those who
 * did it together are each credited at their own cost (ADR-0002 §1), its assignee at the cost
 * stored with the plan; one who isn't its assignee picks it up, and the weekly settlement credits
 * them, not the assignee (§4). For a child whose completions a head approves, it waits for that,
 * unless a head who may approve it logs it (ADR-0006 §4, clarification), and the heads who may are
 * told (ADR-0014 §2). Logging it for someone else is written to the activity log, once per member
 * credited besides whoever logs it (ADR-0018 §5), and so is picking it up, once per member
 * credited, as done to its assignee (§5, clarification). A pick-up by someone the task's rules
 * keep it from is refused when they log it themselves, or a head who sees those rules does; logged
 * by another member, who may not learn of them, it is recorded as any other (ADR-0002 §4,
 * clarification). An occurrence is done once: the same completion sent again changes nothing, and
 * any other finds it done, with who did it (ADR-0019 §6), unless a head logs what a child already
 * did, which approves it. A task counted from when it was last done is due again an interval later,
 * also in a plan already made (ADR-0004 §8, clarification). With `onlyOwn`, for someone's own tools,
 * one that isn't the actor's own isn't found, so it is never picked up (ADR-0025 §1).
 */
export async function completeOccurrence(
  context: HouseholdContext,
  input: unknown,
  { onlyOwn = false }: { onlyOwn?: boolean } = {},
): Promise<CompleteOccurrenceResult> {
  const parsed = v.safeParse(completeInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const actor = context.member;
  const doerIds = [...new Set(parsed.output.doers ?? [actor.id])];
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<CompleteOccurrenceResult> => {
    // As settling locks it, so that a week never settles without what is being done in it.
    const planning = await planningOf(tx, { lock: true });
    const { calendar } = planning;
    const doers = await membersOf(tx, doerIds);
    if (doers.length !== doerIds.length) return { ok: false, error: 'not-found' };
    if (!doers.every((member) => can(actor, { action: 'completion.log', member }))) {
      return { ok: false, error: 'not-allowed' };
    }
    // Locked, so of two taps at the same moment, the second finds it done.
    const [occurrence] = await tx
      .select({
        status: occurrences.status,
        date: occurrences.date,
        duration: tasks.duration,
        taskId: tasks.id,
      })
      .from(occurrences)
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(eq(occurrences.id, parsed.output.occurrence))
      .for('update', { of: occurrences });
    if (!occurrence) return { ok: false, error: 'not-found' };
    if (occurrence.status === 'done') {
      return alreadyDone(tx, parsed.output.occurrence, actor, doerIds);
    }
    const now = context.clock.now();
    const week = await thisPlanWeek(tx, now);
    const over = occurrence.date < week.start.toString();
    if (occurrence.status !== 'open') return { ok: false, error: over ? 'week-over' : 'closed' };

    const [planned] = await tx
      .select({ planId: plans.id, assignee: assignments.memberId, cost: assignments.cost })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .where(
        and(
          eq(assignments.occurrenceId, parsed.output.occurrence),
          eq(plans.weekStart, week.start.toString()),
          eq(plans.status, 'published'),
        ),
      );
    if (!planned) return { ok: false, error: over ? 'week-over' : 'not-this-week' };
    // Done by others than its assignee, it is picked up: their work now (ADR-0006 §3).
    const { assignee, cost } = planned;
    // What nobody has in a household of one is its member's (ADR-0036 §2).
    if (onlyOwn && (assignee ?? (await onlyMemberOf(tx))) !== actor.id) {
      return { ok: false, error: 'not-found' };
    }
    const pickers = assignee === null || doerIds.includes(assignee) ? [] : doerIds;
    const seesRules = can(actor, { action: 'household.tasks' });
    const told = pickers.filter((picker) => seesRules || picker === actor.id);
    if (told.length > 0) {
      const againstRule = await rulesAgainst(tx);
      const refused = told.filter((picker) =>
        againstRule(occurrence.taskId, picker, week.start.toString()),
      );
      if (refused.length > 0) return { ok: false, error: 'not-for-them', members: refused };
    }

    const at = new Date(now.epochMilliseconds);
    const [completion] = await tx
      .insert(completions)
      .values({
        householdId,
        occurrenceId: parsed.output.occurrence,
        planId: planned.planId,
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
    const assigned =
      assignee === null || cost === null ? undefined : { member: assignee, points: cost };
    const waits = new Set(
      doers
        .filter(
          (member) => member.needsApproval && !can(actor, { action: 'completion.approve', member }),
        )
        .map((member) => member.id),
    );
    await tx.insert(completionCredits).values(
      creditsOf(task, doerIds, assigned).map(({ member, points }) => ({
        householdId,
        completionId: completion.id,
        memberId: member,
        points,
        approval: waits.has(member) ? ('pending' as const) : null,
      })),
    );
    await tx
      .update(occurrences)
      .set({ status: 'done' })
      .where(eq(occurrences.id, parsed.output.occurrence));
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
        subjectId: assignee,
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
  });
}

/**
 * For an occurrence done already: the same completion sent again, by whoever logged it for the
 * same members, changes nothing (ADR-0008 §7, ADR-0019 §6). A head logging what waits for their
 * approval, for the same members, approves it, as logging it first would have (ADR-0006 §4,
 * clarification). Any other is told who did it.
 */
async function alreadyDone(
  tx: Transaction,
  occurrenceId: string,
  actor: Member,
  doerIds: readonly string[],
): Promise<CompleteOccurrenceResult> {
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
