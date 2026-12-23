import { assignments, occurrences, plans, type Transaction } from '@householdr/db';
import { linkedPairs, occurrenceId, type PlannedOccurrence } from '@householdr/domain';
import { and, eq, gte, lte, or } from 'drizzle-orm';
import type { rulesByTask } from '../tasks/task-rules';

/** What earlier weeks mean for a week's same-person links. */
interface EarlierLinks {
  /**
   * All the occurrences this week's links are worked out over: its own, and those of earlier plans
   * they may belong with.
   */
  pairedAmong: PlannedOccurrence[];
  /** Who this week's linked occurrences go to because of last week: member ids by occurrence id. */
  carried: Map<string, string>;
}

/**
 * What the plans before `weekStart` mean for the links in `rules` between the occurrences of
 * `thisWeek` (ADR-0001 §7, clarification). When an occurrence assigned in last week's plan pairs
 * with one of this week's, that one goes to the same member, only for those `counts` takes of last
 * week's. And one that rolled over into this week pairs with its own partner in an earlier plan,
 * not with a later occurrence.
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
  const [first] = thisWeek.map(({ date }) => date.toString()).toSorted();
  if (links.size === 0 || !first) return { pairedAmong: [...thisWeek], carried: new Map() };
  const rows = await tx
    .select({
      weekEnd: plans.weekEnd,
      taskId: occurrences.taskId,
      date: occurrences.date,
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
        // Last week's, and any from the earliest date one that rolled over can pair from.
        or(eq(plans.weekEnd, weekStart.toString()), gte(occurrences.date, first)),
      ),
    );
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const ours = new Set(thisWeek.map(({ id }) => id));
  const members = new Map<string, string>();
  // By id, as one that rolled over is in several plans. One still open is this week's too: it pairs
  // as one of this week's. One nobody has still pairs, so the one before it isn't joined to a later
  // one; it carries nobody.
  const earlier = new Map<string, PlannedOccurrence>();
  for (const row of rows) {
    const date = Temporal.PlainDate.from(row.date);
    const id = occurrenceId(row.taskId, date);
    if (ours.has(id)) continue;
    if (row.memberId !== null && row.weekEnd === weekStart.toString()) {
      members.set(id, row.memberId);
    }
    earlier.set(id, {
      id,
      task: row.taskId,
      date,
      window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
    });
  }
  const pairedAmong = [...earlier.values(), ...thisWeek];
  const carried = new Map<string, string>();
  for (const [one, next] of linkedPairs(pairedAmong, links)) {
    const member = members.get(one.id);
    if (member !== undefined && ours.has(next.id) && counts(one.id)) carried.set(next.id, member);
  }
  return { pairedAmong, carried };
}
