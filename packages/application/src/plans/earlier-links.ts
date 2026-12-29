import { assignments, occurrences, plans, type Transaction, scheduleDate } from '@householdr/db';
import {
  linkedPairs,
  occurrenceId,
  type PairedOccurrence,
  type PlannedOccurrence,
} from '@householdr/domain';
import { and, eq, gte, inArray, lte, min } from 'drizzle-orm';
import type { rulesByTask } from '../tasks/task-rules';

/** What earlier weeks mean for a week's same-person links. */
interface EarlierLinks {
  /**
   * All the occurrences this week's links are worked out over: its own, and those of earlier plans
   * they may belong with.
   */
  pairedAmong: PairedOccurrence[];
  /** Who this week's linked occurrences go to because of last week: member ids by occurrence id. */
  carried: Map<string, string>;
}

/**
 * What the plans before `weekStart` mean for the links in `rules` between the occurrences of
 * `thisWeek` (ADR-0001 §7, clarification). When an occurrence assigned in last week's plan pairs
 * with one of this week's, that one goes to the same member, only for those `counts` takes of last
 * week's. And one that rolled over pairs with its own partner in an earlier plan, not with a later
 * occurrence. It reads only tasks in a link, so nothing for a household without any.
 */
export async function earlierLinks(
  tx: Transaction,
  weekStart: Temporal.PlainDate,
  timeZone: string,
  rules: Awaited<ReturnType<typeof rulesByTask>>,
  thisWeek: readonly PlannedOccurrence[],
  counts: (occurrence: string) => boolean = () => true,
): Promise<EarlierLinks> {
  const links = new Map(
    [...rules].flatMap(([id, { linkedTo }]) =>
      linkedTo === undefined ? [] : [[id, linkedTo] as const],
    ),
  );
  const none = { pairedAmong: [...thisWeek], carried: new Map<string, string>() };
  if (links.size === 0) return none;
  const lastWeek = eq(plans.weekEnd, weekStart.toString());
  // From the earliest first part in last week's plan or this one, which may have rolled over.
  const [before] = await tx
    .select({ date: min(occurrences.date) })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(and(lastWeek, inArray(occurrences.taskId, [...links.keys()])));
  const [earliest] = [
    ...(before?.date ? [before.date] : []),
    ...thisWeek.filter(({ task }) => links.has(task)).map(({ date }) => date.toString()),
  ].toSorted();
  if (earliest === undefined) return none;
  const rows = await tx
    .select({
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
      taskId: occurrences.taskId,
      date: scheduleDate,
      windowStart: occurrences.windowStart,
      windowEnd: occurrences.windowEnd,
      memberId: assignments.memberId,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(
      and(
        lte(plans.weekEnd, weekStart.toString()),
        gte(occurrences.date, earliest),
        inArray(occurrences.taskId, [...links].flat()),
      ),
    )
    .orderBy(plans.weekStart);
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const ours = new Set(thisWeek.map(({ id }) => id));
  const members = new Map<string, string>();
  // By id, as one that rolled over is in several plans, the earliest first. One nobody has still
  // pairs, so the one before it isn't joined to a later one; it carries nobody.
  const earlier = new Map<string, PairedOccurrence & Required<Pick<PairedOccurrence, 'planned'>>>();
  for (const row of rows) {
    const date = Temporal.PlainDate.from(row.date);
    const id = occurrenceId(row.taskId, date);
    const start = Temporal.PlainDate.from(row.weekStart);
    if (row.memberId !== null && row.weekEnd === weekStart.toString()) {
      members.set(id, row.memberId);
    }
    earlier.set(id, {
      id,
      task: row.taskId,
      date,
      window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
      planned: { first: earlier.get(id)?.planned.first ?? start, last: start },
    });
  }
  // One of last week still open is this week's too: it pairs as one of this week's.
  const pairedAmong = [
    ...[...earlier.values()].filter(({ id }) => !ours.has(id)),
    ...thisWeek.map((occurrence) => ({
      ...occurrence,
      planned: {
        first: earlier.get(occurrence.id)?.planned.first ?? weekStart,
        last: weekStart,
      },
    })),
  ];
  const carried = new Map<string, string>();
  for (const [one, next] of linkedPairs(pairedAmong, links)) {
    const member = members.get(one.id);
    const goes = !ours.has(one.id) && ours.has(next.id) && counts(one.id);
    if (member !== undefined && goes) carried.set(next.id, member);
  }
  return { pairedAmong, carried };
}
