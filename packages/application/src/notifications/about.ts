import {
  assignments,
  members,
  occurrences,
  swaps,
  tasks,
  type SwapStatus,
  type Transaction,
} from '@householdr/db';
import type { NotificationKind } from '@householdr/domain';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { shownName } from '../households/former-members';

/** The first and the last day of a plan's week. */
export interface PlanDays<Day = Temporal.PlainDate> {
  first: Day;
  last: Day;
}

/**
 * What a notification is about, which its sentence says in the reader's words when it is shown
 * (ADR-0014 §6, §7, clarifications): the week of the plan it is about; for a changed plan, how many
 * of the reader's tasks changed, never why (§2); and for a swap's, the member on the other side of
 * it as the household sees them, none for a former member (ADR-0012 §6), and the tasks given and,
 * for a trade, taken in return. A swap proposed to the reader that no longer applies says so when
 * they open it (ADR-0019 §6; ADR-0014 §2, clarification). One of the reader's that closed names
 * only the task they offered: never who was on the other side, so never that they left, nor why
 * (ADR-0018 §8). That a member is no longer in the household names them as the household's history
 * does, none for a former member who didn't choose their name (ADR-0014 §2, clarification).
 */
export type NotificationAbout<Day = Temporal.PlainDate> =
  | { kind: 'plan.drafted' | 'plan.published'; week: PlanDays<Day> }
  | { kind: 'plan.changed'; week: PlanDays<Day>; count: number }
  | (SwapAbout<Day> & { kind: 'swap.proposed'; applies: boolean })
  | (SwapAbout<Day> & { kind: 'swap.accepted' | 'swap.declined' })
  | { kind: 'swap.closed'; week: PlanDays<Day>; give: string }
  | { kind: 'membership.ended'; member: string | null };

/** What a swap's notification is about. */
interface SwapAbout<Day> {
  week: PlanDays<Day>;
  member: string | null;
  give: string;
  take: string | null;
}

/** A stored notification, with the plan it is about, if any. */
interface Stored {
  kind: NotificationKind;
  weekStart: string | null;
  weekEnd: string | null;
  swapId: string | null;
  changed: string[] | null;
  subjectId: string | null;
}

/** The days of a plan from its start and its end, which is the first day of the next week. */
const daysOf = ({ weekStart, weekEnd }: Stored): PlanDays => {
  if (weekStart === null || weekEnd === null) throw new Error('A plan’s notification without it.');
  return {
    first: Temporal.PlainDate.from(weekStart),
    last: Temporal.PlainDate.from(weekEnd).subtract({ days: 1 }),
  };
};

/** The members `ids` as the household's history names them (ADR-0012 §6). */
async function namesOf(tx: Transaction, ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: members.id, name: shownName() })
    .from(members)
    .where(inArray(members.id, ids));
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/** A swap as its notifications name it. */
interface SwapNames {
  status: SwapStatus;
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
      status: swaps.status,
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

/**
 * The notifications of `rows` that offer a swap that has closed since: answered, or no longer
 * applying for whatever reason. Their push or e-mail line is dropped, as a reminder whose task is
 * done or whose window closed is (ADR-0014 §4, clarification): it would ask what can no longer be
 * answered, and a leave overnight would show in it (ADR-0018 §8). The list keeps them, and says
 * the offer no longer applies when opened (§2, clarification).
 */
export async function closedOffers(
  tx: Transaction,
  rows: readonly { id: string; kind: NotificationKind; swapId: string | null }[],
): Promise<Set<string>> {
  const offers = rows.flatMap(({ id, kind, swapId }) =>
    kind === 'swap.proposed' && swapId !== null ? [{ id, swapId }] : [],
  );
  if (offers.length === 0) return new Set();
  const closed = await tx
    .select({ id: swaps.id })
    .from(swaps)
    .where(
      and(
        inArray(
          swaps.id,
          offers.map(({ swapId }) => swapId),
        ),
        ne(swaps.status, 'pending'),
      ),
    );
  const swapIds = new Set(closed.map(({ id }) => id));
  return new Set(offers.filter(({ swapId }) => swapIds.has(swapId)).map(({ id }) => id));
}

/** Each of `rows` with what it is about, in the same order. */
export async function aboutEach<Row extends Stored>(
  tx: Transaction,
  rows: readonly Row[],
): Promise<(Row & { about: NotificationAbout })[]> {
  const swapIds = rows.flatMap(({ swapId }) => (swapId === null ? [] : [swapId]));
  const swapOf = await swapsOf(tx, [...new Set(swapIds)]);
  const subjects = rows.flatMap(({ subjectId }) => (subjectId === null ? [] : [subjectId]));
  const nameOf = await namesOf(tx, [...new Set(subjects)]);
  return rows.map((row) => {
    const { kind } = row;
    switch (kind) {
      case 'plan.drafted':
      case 'plan.published':
        return { ...row, about: { kind, week: daysOf(row) } };
      case 'plan.changed':
        return { ...row, about: { kind, week: daysOf(row), count: row.changed?.length ?? 0 } };
      case 'membership.ended': {
        // Their profile is gone if they had nothing to keep, as the history has it (ADR-0012 §6).
        const member = row.subjectId === null ? null : (nameOf.get(row.subjectId) ?? null);
        return { ...row, about: { kind, member } };
      }
      case 'swap.proposed':
      case 'swap.accepted':
      case 'swap.declined':
      case 'swap.closed': {
        const swap = row.swapId === null ? undefined : swapOf.get(row.swapId);
        if (!swap) throw new Error('A swap’s notification without its swap.');
        const week = daysOf(row);
        if (kind === 'swap.closed') return { ...row, about: { kind, week, give: swap.give } };
        // The member on the other side: who proposed it, or who answered it.
        const member = kind === 'swap.proposed' ? swap.proposer : swap.answerer;
        const names = { week, member, give: swap.give, take: swap.take };
        if (kind === 'swap.proposed') {
          return { ...row, about: { kind, ...names, applies: swap.status !== 'void' } };
        }
        return { ...row, about: { kind, ...names } };
      }
    }
  });
}
