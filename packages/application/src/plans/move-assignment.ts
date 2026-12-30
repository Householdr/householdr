import {
  activityLog,
  announceChange,
  assignments,
  atVersion,
  inHousehold,
  members,
  nextVersion,
  occurrences,
  plans,
  tasks,
  type Transaction,
} from '@householdr/db';
import { can, householdDate, type RuleAgainst } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { isCurrentMember } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import type { HouseholdContext } from '../households/membership';
import { householdBurdens } from '../burdens/household-burdens';
import { notifyPlanChanged } from '../notifications/notify';
import { closeOffersOf } from './close-offers';
import { rulesAgainst } from '../tasks/rules-against';
import { loggedTaskName, taskNameOf, type TaskName } from '../tasks/task-name';

/**
 * What moving sends (CODE-12): the assignment, the version of it the head saw, to whom, or null for
 * nobody, and whether they were warned that a rule of the task is against it and go ahead.
 */
const moveInput = v.object({
  assignment: v.pipe(v.string(), v.uuid()),
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
  member: v.nullable(v.pipe(v.string(), v.uuid())),
  despiteRule: v.optional(v.boolean(), false),
});

type MoveAssignmentResult =
  | { ok: true }
  /** Only heads move occurrences, once signed in with two factors (ADR-0006 §2–§3). */
  | { ok: false; error: 'not-allowed' }
  /** Not an assignment, version and member. */
  | { ok: false; error: 'invalid' }
  /** No such assignment, or no such member, in the household. */
  | { ok: false; error: 'not-found' }
  /**
   * Done already, or in a plan whose week is over: it stays as it is. For nobody, also when its plan
   * is published, or the household has one member.
   */
  | { ok: false; error: 'not-movable' }
  /** To whoever has it already, so there is nothing to change. */
  | { ok: false; error: 'already-theirs' }
  /** It changed since the head saw it (ADR-0019 §5). */
  | { ok: false; error: 'conflict' }
  /** A rule of the task is against it: the head is warned, and can go ahead (ADR-0001 §7). */
  | { ok: false; error: 'against-rule'; rule: RuleAgainst };

/**
 * Moves an open occurrence of a plan to a member, by a head (ADR-0006 §2–§3): in a draft, as a
 * pre-assignment that drafting it again keeps (ADR-0001 §7); in a published plan whose week isn't
 * over, as a reassignment, the explicit event that changes a frozen plan. Either way its reason is
 * "assigned by head", and it costs the member its minutes times their own burden (ADR-0003 §1). A
 * reassignment after publishing is logged, naming whom it was taken from and given to (ADR-0018
 * §5), and both are told their plan changed (ADR-0014 §2, clarification); one in a draft isn't
 * either, as only heads see a draft (ADR-0006 §2, clarification). To someone the task's rules keep
 * it from, only once the head was warned and goes ahead (ADR-0001 §7, clarification). An offer to swap
 * it that waits for an answer closes (ADR-0002 §5, clarification).
 *
 * To nobody, it is taken away from everyone, in a draft only, and drafting that again leaves it so
 * (ADR-0006 §2, clarification).
 */
export async function moveAssignment(
  context: HouseholdContext,
  input: unknown,
): Promise<MoveAssignmentResult> {
  const parsed = v.safeParse(moveInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { assignment, version, member, despiteRule } = parsed.output;
  return inHousehold(context.db, context.householdId, async (tx): Promise<MoveAssignmentResult> => {
    // Before the assignment and its members, as leaving locks them, so the two never deadlock.
    const { planning, actor } = await holdHousehold(tx, context);
    const mayDraft = can(actor, { action: 'plan.draft' });
    const mayReassign = can(actor, { action: 'plan.reassign' });
    if (!mayDraft && !mayReassign) return { ok: false, error: 'not-allowed' };
    const { calendar } = planning;
    const [row] = await tx
      .select({
        planId: plans.id,
        planStatus: plans.status,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        memberId: assignments.memberId,
        version: assignments.version,
        status: occurrences.status,
        name: tasks.name,
        template: tasks.template,
        taskId: tasks.id,
        duration: tasks.duration,
      })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(eq(assignments.id, assignment));
    // Only to someone still in the household (ADR-0005 §4), or nobody.
    const known = member === null || (await isInHousehold(tx, member));
    if (!row || !known) return { ok: false, error: 'not-found' };
    const published = row.planStatus === 'published';
    if (!(published ? mayReassign : mayDraft)) return { ok: false, error: 'not-allowed' };
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const over = Temporal.PlainDate.compare(today, Temporal.PlainDate.from(row.weekEnd)) >= 0;
    if (row.status !== 'open' || over) return { ok: false, error: 'not-movable' };
    if (member === null && (published || (await onlyMemberOf(tx)) !== undefined)) {
      return { ok: false, error: 'not-movable' };
    }
    if (row.version !== version) return { ok: false, error: 'conflict' };
    if (row.memberId === member) {
      // Taken away from everyone already is as asked; one they have wasn't given to them now.
      return member === null ? { ok: true } : { ok: false, error: 'already-theirs' };
    }
    if (member !== null) {
      const rule = (await rulesAgainst(tx))(row.taskId, member, row.weekStart);
      if (rule && !despiteRule) return { ok: false, error: 'against-rule', rule };
    }
    const moved = await tx
      .update(assignments)
      .set({
        ...(member === null
          ? { memberId: null, cost: null, reason: null, unassignedCause: 'unassigned by head' }
          : {
              memberId: member,
              cost: row.duration * (await householdBurdens(tx, today))(row.taskId, member),
              reason: 'assigned by head',
              unassignedCause: null,
            }),
        unlistedOn: null,
        version: nextVersion(assignments),
      })
      .where(atVersion(assignments, assignment, version))
      .returning({ id: assignments.id });
    if (moved.length === 0) return { ok: false, error: 'conflict' };
    await closeOffersOf(tx, context.clock.now(), [assignment]);
    if (published && member !== null) {
      await logMove(tx, context, { from: row.memberId, to: member, task: taskNameOf(row) });
      const changes = [row.memberId, member].flatMap((changed) =>
        changed === null ? [] : [{ member: changed, assignment }],
      );
      await notifyPlanChanged(tx, context.householdId, context.clock.now(), context.member.id, {
        week: Temporal.PlainDate.from(row.weekStart),
        changes,
      });
    } else {
      // A head publishes the draft as it is now (ADR-0019 §5).
      await tx
        .update(plans)
        .set({ version: nextVersion(plans) })
        .where(eq(plans.id, row.planId));
    }
    await announceChange(tx, published ? 'plan' : 'draft', context.member.id);
    return { ok: true };
  });
}

/** Whether `member` is in the household now. */
async function isInHousehold(tx: Transaction, member: string) {
  const [found] = await tx
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.id, member), isCurrentMember));
  return found !== undefined;
}

/**
 * Logs a reassignment after publishing (ADR-0018 §5): that the task was taken off whoever had it
 * and given to its new member, naming the task, which every member sees in the plan anyway. A head
 * acting on their own part isn't logged as done to them.
 */
async function logMove(
  tx: Transaction,
  context: HouseholdContext,
  { from, to, task }: { from: string | null; to: string; task: TaskName },
) {
  const actorId = context.member.id;
  const at = new Date(context.clock.now().epochMilliseconds);
  const entry = (action: 'assignment.taken' | 'assignment.given', subjectId: string) => ({
    householdId: context.householdId,
    at,
    actorId,
    action,
    subjectId,
    ...loggedTaskName(task),
  });
  const entries = [
    ...(from !== null && from !== actorId ? [entry('assignment.taken', from)] : []),
    ...(to === actorId ? [] : [entry('assignment.given', to)]),
  ];
  if (entries.length > 0) await tx.insert(activityLog).values(entries);
}
