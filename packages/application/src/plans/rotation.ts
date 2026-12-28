import { assignments, completions, occurrences, plans, type Transaction } from '@householdr/db';
import type { PlanWeek } from '@householdr/domain';
import { and, countDistinct, eq, inArray, isNotNull, lt, lte, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Planning } from './planning';

/** The tasks of earlier plans that count against giving them to a member again. */
interface Rotation {
  lastWeek: ReadonlySet<string>;
  hadTwice: ReadonlySet<string>;
}

/**
 * What the plans before `week` say about giving a member the tasks `inPlan` again, a task for each
 * occurrence that is work of the week in its whole plan: with `not-three-times` on, those that come
 * once in it and that the member had in the last two published plans they were in, after swaps
 * (ADR-0040 §1); without, those the member had in last week's plan (ADR-0001 §7).
 */
export async function rotationOf(
  tx: Transaction,
  week: PlanWeek,
  inPlan: readonly string[],
  { notThreeTimes }: Planning,
): Promise<(member: string) => Rotation> {
  const none: ReadonlySet<string> = new Set();
  if (!notThreeTimes) {
    const lastWeek = await tx
      .select({ memberId: assignments.memberId, taskId: occurrences.taskId })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .where(eq(plans.weekEnd, week.start.toString()));
    return (member) => ({ lastWeek: tasksOf(lastWeek, member), hadTwice: none });
  }
  const once = inPlan.filter((task) => inPlan.indexOf(task) === inPlan.lastIndexOf(task));
  if (once.length === 0) return () => ({ lastWeek: none, hadTwice: none });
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
  return (member) => ({ lastWeek: none, hadTwice: tasksOf(twice, member) });
}

const tasksOf = (rows: { memberId: string | null; taskId: string }[], member: string) =>
  new Set(rows.filter(({ memberId }) => memberId === member).map(({ taskId }) => taskId));
