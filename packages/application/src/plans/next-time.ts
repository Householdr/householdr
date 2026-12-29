import {
  announceChange,
  assignments,
  nextVersion,
  occurrences,
  plans,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import { householdDate, nextTime, occurrenceId } from '@householdr/domain';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { onlyMemberOf } from '../households/household-of-one';
import { notifyPlanChanged } from '../notifications/notify';
import { allocateInto } from './allocate-into';
import { removeUnplanned, tasksOf } from './draft-plan';
import { awaySince, type Planning } from './planning';

/** Who changed the plans of which household, and when. */
export interface Change {
  householdId: string;
  now: Temporal.Instant;
  actor: string;
}

/**
 * Brings the plans already made, drafts and published ones alike, in line with when task `taskId` is
 * due next, now that `actor` marked it done or took that back (ADR-0004 §8, clarification); nothing
 * for a task that isn't counted from when it was last done. Its next occurrence is allocated into
 * them on its own, without touching what is assigned (ADR-0006 §3), and one that isn't next any more
 * leaves them; a plan in which neither happens stays as it is. In a draft, it goes to whoever a head
 * gave the one it follows, or to nobody if a head took that away from everyone (ADR-0006 §2). Whoever gets it in a published plan is told their plan
 * changed, once, unless they are `actor` (ADR-0014 §2, clarification). Its caller holds the
 * household's planning lock and has stored what changed.
 */
export async function planNextTime(
  tx: Transaction,
  { householdId, planning, now, actor }: Change & { planning: Planning },
  taskId: string,
  /** The occurrence whose completion was taken back, if that is what happened. */
  takenBack?: string,
) {
  const { timeZone } = planning.calendar;
  const found = (await tasksOf(tx, timeZone)).find(({ task }) => task.id === taskId)?.task;
  if (found?.recurrence.kind !== 'sinceLastDone') return;
  const { recurrence } = found;
  const today = householdDate(now, timeZone);
  const made = await plansFrom(tx, today);
  const last = made.at(-1);
  if (!last) return;
  const held = await heldOf(
    tx,
    taskId,
    made.map(({ plan }) => plan.id),
  );
  const only = await onlyMemberOf(tx);
  const next = nextTime({
    recurrence,
    away: await awaySince(tx, recurrence.lastDone ?? recurrence.start, last.week, only),
    open: held
      .filter(({ status }) => status === 'open')
      .map(({ id, date }) => ({ id, date: Temporal.PlainDate.from(date) })),
    plans: made.map(({ plan, week }) => ({
      week,
      holds: new Set(held.filter(({ planId }) => planId === plan.id).map(({ date }) => date)),
    })),
    ...(takenBack !== undefined && { takenBack }),
  });

  // The plans of the weeks after this one, which don't hold what closes with this week.
  const after = made.filter(({ week }) => Temporal.PlainDate.compare(week.start, today) > 0);
  const leaving = held.filter(
    ({ id, planId }) =>
      next.leaves.includes(id) ||
      (next.closes.includes(id) && after.some(({ plan }) => plan.id === planId)),
  );
  if (leaving.length > 0) {
    await leave(tx, { householdId, now, actor }, made, leaving);
    await removeUnplanned(tx);
  }
  const [following] = after;
  if (following && next.closes.length > 0) {
    await tx
      .update(occurrences)
      .set({ closedByPlan: following.plan.id })
      .where(inArray(occurrences.id, next.closes));
  }

  const told = new Set<string>();
  for (const { plan, week } of made) {
    if (!next.enters.includes(week)) continue;
    const change = await allocateInto(
      tx,
      { householdId, planning, plan, now, actor },
      {
        id: occurrenceId(taskId, next.date),
        task: taskId,
        date: next.date,
        window: {
          start: week.start.toZonedDateTime({ timeZone }),
          end: week.end.toZonedDateTime({ timeZone }),
        },
      },
      found,
      plan.status === 'draft' ? placedWith(held, plan.id) : undefined,
    );
    // Carried over into the week after, it is still one change.
    if (plan.status === 'draft' || !change || told.has(change.member)) continue;
    told.add(change.member);
    await notifyPlanChanged(tx, householdId, now, actor, { week: week.start, changes: [change] });
  }
}

type MadePlan = Awaited<ReturnType<typeof plansFrom>>[number];
type Held = Awaited<ReturnType<typeof heldOf>>[number];

/** The plans of the weeks not over on `today`, drafts and published, soonest first. */
export async function plansFrom(tx: Transaction, today: Temporal.PlainDate) {
  const rows = await tx
    .select({
      id: plans.id,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
      status: plans.status,
      draftedAt: plans.draftedAt,
    })
    .from(plans)
    .where(gt(plans.weekEnd, today.toString()))
    .orderBy(asc(plans.weekStart));
  return rows.map((plan) => ({
    plan,
    week: {
      start: Temporal.PlainDate.from(plan.weekStart),
      end: Temporal.PlainDate.from(plan.weekEnd),
    },
  }));
}

/** What the plans `planIds` hold of task `taskId`, soonest first. */
async function heldOf(tx: Transaction, taskId: string, planIds: string[]) {
  return tx
    .select({
      planId: assignments.planId,
      assignment: assignments.id,
      member: assignments.memberId,
      reason: assignments.reason,
      cause: assignments.unassignedCause,
      id: occurrences.id,
      date: scheduleDate,
      status: occurrences.status,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(and(eq(occurrences.taskId, taskId), inArray(assignments.planId, planIds)))
    .orderBy(asc(occurrences.date));
}

/**
 * Who a head gave the task to in draft `planId`, by the last of its occurrences there; `null` if they
 * took it away from everyone.
 */
const placedWith = (held: readonly Held[], planId: string) => {
  const last = held.filter((row) => row.planId === planId).at(-1);
  if (last?.cause === 'unassigned by head') return null;
  return last?.reason === 'assigned by head' ? (last.member ?? undefined) : undefined;
};

/**
 * Takes the assignments `leaving` out of the plans `made` they are in. A draft that changes
 * moves on to a new version, so a head publishes it as it is now (ADR-0019 §5).
 */
async function leave(
  tx: Transaction,
  { householdId, now, actor }: Change,
  made: readonly MadePlan[],
  leaving: readonly Held[],
) {
  const changed = made.filter(({ plan }) => leaving.some(({ planId }) => planId === plan.id));
  const published = changed.filter(({ plan }) => plan.status === 'published');
  for (const { plan, week } of published) {
    for (const { planId, member, assignment } of leaving) {
      if (planId !== plan.id || member === null) continue;
      // As a change of their own: it only undoes the news of it that is still to go out.
      await notifyPlanChanged(tx, householdId, now, member, {
        week: week.start,
        changes: [{ member, assignment }],
      });
    }
  }
  await tx.delete(assignments).where(
    inArray(
      assignments.id,
      leaving.map(({ assignment }) => assignment),
    ),
  );
  const drafts = changed.filter(({ plan }) => plan.status === 'draft').map(({ plan }) => plan.id);
  if (drafts.length > 0) {
    await tx
      .update(plans)
      .set({ version: nextVersion(plans) })
      .where(inArray(plans.id, drafts));
    await announceChange(tx, 'draft', actor);
  }
  if (published.length > 0) await announceChange(tx, 'plan', actor);
}
