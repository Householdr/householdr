import { assignments, inHousehold, occurrences, plans, scheduleDate, tasks } from '@householdr/db';
import { can } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/context';
import type { Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { membersOf, thisPlanWeek } from './completion-week';
import { alreadyDone, recordCompletion } from './record-completion';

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
  const doerIds = [...new Set(parsed.output.doers ?? [context.member.id])];
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<CompleteOccurrenceResult> => {
    // As settling locks it, so that a week never settles without what is being done in it.
    const { planning, actor } = await holdHousehold(tx, context);
    const doers = await membersOf(tx, doerIds);
    if (doers.length !== doerIds.length) return { ok: false, error: 'not-found' };
    if (!doers.every((member) => can(actor, { action: 'completion.log', member }))) {
      return { ok: false, error: 'not-allowed' };
    }
    // Locked, so of two taps at the same moment, the second finds it done.
    const [occurrence] = await tx
      .select({
        status: occurrences.status,
        date: scheduleDate,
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
    // What nobody has in a household of one is its member's (ADR-0036 §2).
    if (onlyOwn && (planned.assignee ?? (await onlyMemberOf(tx))) !== actor.id) {
      return { ok: false, error: 'not-found' };
    }
    const { taskId, duration } = occurrence;
    return recordCompletion(
      tx,
      { householdId, actor },
      { planning, now, week },
      {
        occurrence: { id: parsed.output.occurrence, taskId, duration },
        planId: planned.planId,
        assigned: planned.assignee === null ? undefined : { ...planned, member: planned.assignee },
        doers,
      },
    );
  });
}
