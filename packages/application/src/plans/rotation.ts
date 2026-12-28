import { assignments, completions, occurrences, plans, type Transaction } from '@householdr/db';
import type { PlanWeek } from '@householdr/domain';
import { and, countDistinct, eq, inArray, isNotNull, lt, lte, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

/**
 * Which of the tasks `inPlan`, a task for each occurrence that is work of `week` in its whole plan, a
 * member had the last two times (ADR-0040 §1): those that come once in it and that the member had in
 * the last two published plans before it they were in, after swaps.
 */
export async function hadTwiceOf(
  tx: Transaction,
  week: PlanWeek,
  inPlan: readonly string[],
): Promise<(member: string) => ReadonlySet<string>> {
  const once = inPlan.filter((task) => inPlan.indexOf(task) === inPlan.lastIndexOf(task));
  if (once.length === 0) return () => new Set();
  const doneIn = alias(plans, 'done_in');
  const had = tx
    .select({
      memberId: assignments.memberId,
      taskId: occurrences.taskId,
      weekStart: plans.weekStart,
      timesAgo:
        sql<number>`dense_rank() over (partition by ${occurrences.taskId} order by ${plans.weekStart} desc)`.as(
          'times_ago',
        ),
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(
      and(
        lt(plans.weekStart, week.start.toString()),
        eq(plans.status, 'published'),
        inArray(occurrences.taskId, once),
        // Carried over but done before its week began is no work of that week (ADR-0002 §2).
        notExists(
          tx
            .select({ id: completions.id })
            .from(completions)
            .innerJoin(doneIn, eq(doneIn.id, completions.planId))
            .where(
              and(
                eq(completions.occurrenceId, assignments.occurrenceId),
                lt(doneIn.weekStart, plans.weekStart),
              ),
            ),
        ),
      ),
    )
    .as('had');
  const twice = await tx
    .select({ memberId: had.memberId, taskId: had.taskId })
    .from(had)
    .where(and(lte(had.timesAgo, 2), isNotNull(had.memberId)))
    .groupBy(had.memberId, had.taskId)
    .having(eq(countDistinct(had.weekStart), 2));
  return (member) =>
    new Set(twice.filter(({ memberId }) => memberId === member).map(({ taskId }) => taskId));
}
