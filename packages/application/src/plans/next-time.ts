import { announceChange, assignments, occurrences, plans, type Transaction } from '@householdr/db';
import { householdDate, nextTime, occurrenceId } from '@householdr/domain';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { notifyPlanChanged } from '../notifications/notify';
import { allocateInto } from './allocate-into';
import { redraftOpen, removeUnplanned, tasksOf } from './draft-plan';
import { awaySince, type Planning } from './planning';

/**
 * Brings the plans already made in line with when task `taskId` is due next, now that `actor` marked
 * it done or took that back (ADR-0004 §8, clarification); nothing for a task that isn't counted from
 * when it was last done. In a published plan, its next occurrence is allocated on its own, without
 * touching what is assigned (ADR-0006 §3), and one that isn't next any more goes; a draft is drafted
 * again, keeping what heads moved. Whoever gets it in a published plan is told their plan changed,
 * unless they are `actor` (ADR-0014 §2, clarification). Its caller holds the household's planning
 * lock and has stored what changed.
 */
export async function planNextTime(
  tx: Transaction,
  {
    householdId,
    planning,
    now,
    actor,
  }: { householdId: string; planning: Planning; now: Temporal.Instant; actor: string },
  taskId: string,
  /** The occurrence whose completion was taken back, if that is what happened. */
  takenBack?: string,
) {
  const { timeZone } = planning.calendar;
  const found = (await tasksOf(tx, timeZone)).find(({ task }) => task.id === taskId)?.task;
  if (found?.recurrence.kind !== 'sinceLastDone') return;
  const { recurrence } = found;
  const open = await tx
    .select({
      id: plans.id,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
      status: plans.status,
    })
    .from(plans)
    .where(gt(plans.weekEnd, householdDate(now, timeZone).toString()))
    .orderBy(asc(plans.weekStart));
  const published = open
    .filter(({ status }) => status === 'published')
    .map((plan) => ({
      plan,
      week: {
        start: Temporal.PlainDate.from(plan.weekStart),
        end: Temporal.PlainDate.from(plan.weekEnd),
      },
    }));
  const last = published.at(-1);
  if (!last) return;
  const held = await tx
    .select({
      planId: assignments.planId,
      assignment: assignments.id,
      member: assignments.memberId,
      id: occurrences.id,
      date: occurrences.date,
      status: occurrences.status,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(
      and(
        eq(occurrences.taskId, taskId),
        inArray(
          assignments.planId,
          published.map(({ plan }) => plan.id),
        ),
      ),
    );
  const next = nextTime({
    recurrence,
    away: await awaySince(tx, recurrence.lastDone ?? recurrence.start, last.week),
    open: held
      .filter(({ status }) => status === 'open')
      .map(({ id, date }) => ({ id, date: Temporal.PlainDate.from(date) })),
    plans: published.map(({ plan, week }) => ({
      week,
      holds: new Set(held.filter(({ planId }) => planId === plan.id).map(({ date }) => date)),
    })),
    ...(takenBack !== undefined && { takenBack }),
  });

  if (next.leaves.length > 0) {
    for (const { plan, week } of published) {
      for (const { planId, id, member, assignment } of held) {
        if (planId !== plan.id || member === null || !next.leaves.includes(id)) continue;
        // As a change of their own: it only undoes the news of it that is still to go out.
        await notifyPlanChanged(tx, householdId, now, member, {
          week: week.start,
          changes: [{ member, assignment }],
        });
      }
    }
    // A draft's go as it is drafted again, once it read who heads gave them to.
    await tx.delete(assignments).where(
      and(
        inArray(assignments.occurrenceId, next.leaves),
        inArray(
          assignments.planId,
          published.map(({ plan }) => plan.id),
        ),
      ),
    );
    await announceChange(tx, 'plan', actor);
  }

  for (const { plan, week } of published) {
    if (!next.enters.includes(week)) continue;
    await allocateInto(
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
    );
  }

  if ((await redraftOpen(tx, { householdId, planning, now })) > 0) {
    await announceChange(tx, 'draft', actor);
  }
  if (next.leaves.length > 0) await removeUnplanned(tx);
}
