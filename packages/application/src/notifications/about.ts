import { assignments, members, occurrences, swaps, tasks, type Transaction } from '@householdr/db';
import type { NotificationKind } from '@householdr/domain';
import { eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { shownName } from '../households/former-members';

/** The first and the last day of a plan's week. */
export interface PlanDays<Day = Temporal.PlainDate> {
  first: Day;
  last: Day;
}

/**
 * What a notification is about, which its sentence says in the reader's words when it is shown
 * (ADR-0014 §6, §7, clarification): the week of the plan it is about, and for a swap's, the member
 * on the other side of it as the household sees them, none for a former member (ADR-0012 §6), and
 * the tasks given and, for a trade, taken in return.
 */
export type NotificationAbout<Day = Temporal.PlainDate> =
  | { kind: 'plan.drafted' | 'plan.published'; week: PlanDays<Day> }
  | {
      kind: 'swap.proposed' | 'swap.accepted' | 'swap.declined';
      week: PlanDays<Day>;
      member: string | null;
      give: string;
      take: string | null;
    };

/** A stored notification, with the plan it is about. */
interface Stored {
  kind: NotificationKind;
  weekStart: string;
  weekEnd: string;
  swapId: string | null;
}

/** The days of a plan from its start and its end, which is the first day of the next week. */
const daysOf = (weekStart: string, weekEnd: string): PlanDays => ({
  first: Temporal.PlainDate.from(weekStart),
  last: Temporal.PlainDate.from(weekEnd).subtract({ days: 1 }),
});

/** A swap as its notifications name it. */
interface SwapNames {
  proposer: string | null;
  answerer: string | null;
  give: string;
  take: string | null;
}

/** The swaps `ids`: who proposed and who answered each, and the tasks given and taken. */
async function swapsOf(tx: Transaction, ids: string[]): Promise<Map<string, SwapNames>> {
  if (ids.length === 0) return new Map();
  const proposer = alias(members, 'proposer');
  const answerer = alias(members, 'answerer');
  const given = alias(assignments, 'given');
  const givenOccurrence = alias(occurrences, 'given_occurrence');
  const givenTask = alias(tasks, 'given_task');
  const taken = alias(assignments, 'taken');
  const takenOccurrence = alias(occurrences, 'taken_occurrence');
  const takenTask = alias(tasks, 'taken_task');
  const rows = await tx
    .select({
      id: swaps.id,
      proposer: shownName(proposer),
      answerer: shownName(answerer),
      give: givenTask.name,
      take: takenTask.name,
    })
    .from(swaps)
    .innerJoin(proposer, eq(proposer.id, swaps.fromMember))
    .innerJoin(answerer, eq(answerer.id, swaps.toMember))
    .innerJoin(given, eq(given.id, swaps.give))
    .innerJoin(givenOccurrence, eq(givenOccurrence.id, given.occurrenceId))
    .innerJoin(givenTask, eq(givenTask.id, givenOccurrence.taskId))
    .leftJoin(taken, eq(taken.id, swaps.take))
    .leftJoin(takenOccurrence, eq(takenOccurrence.id, taken.occurrenceId))
    .leftJoin(takenTask, eq(takenTask.id, takenOccurrence.taskId))
    .where(inArray(swaps.id, ids));
  return new Map(rows.map((row) => [row.id, row]));
}

/** Each of `rows` with what it is about, in the same order. */
export async function aboutEach<Row extends Stored>(
  tx: Transaction,
  rows: readonly Row[],
): Promise<(Row & { about: NotificationAbout })[]> {
  const swapIds = rows.flatMap(({ swapId }) => (swapId === null ? [] : [swapId]));
  const swapOf = await swapsOf(tx, [...new Set(swapIds)]);
  return rows.map((row) => {
    const week = daysOf(row.weekStart, row.weekEnd);
    const { kind } = row;
    switch (kind) {
      case 'plan.drafted':
      case 'plan.published':
        return { ...row, about: { kind, week } };
      case 'swap.proposed':
      case 'swap.accepted':
      case 'swap.declined': {
        const swap = row.swapId === null ? undefined : swapOf.get(row.swapId);
        if (!swap) throw new Error('A swap’s notification without its swap.');
        // The member on the other side: who proposed it, or who answered it.
        const member = kind === 'swap.proposed' ? swap.proposer : swap.answerer;
        return { ...row, about: { kind, week, member, give: swap.give, take: swap.take } };
      }
    }
  });
}
