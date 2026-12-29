import {
  announceChange,
  assignments,
  nextVersion,
  occurrences,
  plans,
  schedules,
  tasks,
  type Transaction,
} from '@householdr/db';
import { and, eq, gt, inArray, notExists, or } from 'drizzle-orm';

// Removing a task, for the use cases that do (CODE-27): a head's, or a one-off by whoever may.

/**
 * Removes task `taskId`, whose row the transaction has claimed at the version its remover saw, and
 * which was on schedule `scheduleId` if any, on `today` in the household's time zone. It goes from
 * drafts and from plans whose week isn't over, where nobody did it yet. A task that has been in a
 * plan otherwise is hidden, not deleted: done work, past plans and the balances keep it by its name
 * (ADR-0001 §1, clarification). Any other goes, with its schedule unless another task uses it too
 * (ADR-0004 §1). Open pages hear that member `by` changed the plans it was in (ADR-0019 §1). The
 * transaction must hold the household's planning lock (`planningOf`), so no
 * draft being made meanwhile plans the task again.
 */
export async function removeClaimed(
  tx: Transaction,
  taskId: string,
  scheduleId: string | null,
  today: Temporal.PlainDate,
  by: string,
) {
  await unplan(tx, taskId, today, by);
  const [kept] = await tx
    .select({ id: occurrences.id })
    .from(occurrences)
    .where(eq(occurrences.taskId, taskId))
    .limit(1);
  if (kept) {
    await tx.update(tasks).set({ removed: true }).where(eq(tasks.id, taskId));
    return;
  }
  // A link to it goes with it (ADR-0001 §7, clarification).
  await tx.update(tasks).set({ linkedTo: null }).where(eq(tasks.linkedTo, taskId));
  await tx.delete(tasks).where(eq(tasks.id, taskId));
  // A "since last done" task, or a one-off, has none (ADR-0004 §4, §8).
  if (scheduleId === null) return;
  await tx
    .delete(schedules)
    .where(
      and(
        eq(schedules.id, scheduleId),
        notExists(tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.scheduleId, scheduleId))),
      ),
    );
}

/**
 * Takes task `taskId`'s occurrences nobody did yet out of the drafts, and out of the published plans
 * whose week isn't over on `today`: this week's, and any published early (ADR-0001 §1,
 * clarification). One an earlier week's plan still holds stays in it, as it was.
 */
async function unplan(tx: Transaction, taskId: string, today: Temporal.PlainDate, by: string) {
  // Locked, as completing one locks it, so one done meanwhile keeps its place in the plan.
  const open = await tx
    .select({ id: occurrences.id })
    .from(occurrences)
    .where(and(eq(occurrences.taskId, taskId), eq(occurrences.status, 'open')))
    .for('update');
  if (open.length === 0) return;
  const left = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(or(eq(plans.status, 'draft'), gt(plans.weekEnd, today.toString())));
  await takeOut(
    tx,
    open.map(({ id }) => id),
    left.map(({ id }) => id),
    by,
  );
}

/**
 * Takes the open occurrences `ids`, which the transaction has locked, out of the plans `from`. A draft
 * that changes moves on to a new version, so a head publishes it as it is now (ADR-0019 §5). Open
 * pages hear that member `by` changed them (ADR-0019 §1). Those no plan holds any more go.
 */
export async function takeOut(tx: Transaction, ids: string[], from: string[], by: string) {
  if (ids.length === 0) return;
  const dropped = await tx
    .delete(assignments)
    .where(and(inArray(assignments.occurrenceId, ids), inArray(assignments.planId, from)))
    .returning({ planId: assignments.planId });
  if (dropped.length > 0) {
    const changed = [...new Set(dropped.map(({ planId }) => planId))];
    const drafts = await tx
      .update(plans)
      .set({ version: nextVersion(plans) })
      .where(and(inArray(plans.id, changed), eq(plans.status, 'draft')))
      .returning({ id: plans.id });
    if (drafts.length > 0) await announceChange(tx, 'draft', by);
    if (drafts.length < changed.length) await announceChange(tx, 'plan', by);
  }
  await tx
    .delete(occurrences)
    .where(
      and(
        inArray(occurrences.id, ids),
        notExists(
          tx
            .select({ id: assignments.id })
            .from(assignments)
            .where(eq(assignments.occurrenceId, occurrences.id)),
        ),
      ),
    );
}
