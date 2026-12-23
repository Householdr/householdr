import { assignments, occurrences, plans, type Transaction } from '@householdr/db';
import { linkedPairs, occurrenceId, type PlannedOccurrence } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import type { rulesByTask } from '../tasks/task-rules';

/**
 * Who this week's linked occurrences go to because of last week (ADR-0001 §7, clarification): when
 * an occurrence assigned in the plan before `weekStart` pairs, by the links in `rules`, with an
 * occurrence of `thisWeek`, that one goes to the same member. Only for those `counts` takes of last
 * week's. Member ids by occurrence id.
 */
export async function carriedLinks(
  tx: Transaction,
  weekStart: Temporal.PlainDate,
  timeZone: string,
  rules: Awaited<ReturnType<typeof rulesByTask>>,
  thisWeek: readonly PlannedOccurrence[],
  counts: (occurrence: string) => boolean = () => true,
): Promise<Map<string, string>> {
  const links = new Map(
    [...rules].flatMap(([id, { linkedTo }]) =>
      linkedTo === undefined ? [] : [[id, linkedTo] as const],
    ),
  );
  if (links.size === 0) return new Map();
  const rows = await tx
    .select({
      taskId: occurrences.taskId,
      date: occurrences.date,
      windowStart: occurrences.windowStart,
      windowEnd: occurrences.windowEnd,
      memberId: assignments.memberId,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(eq(plans.weekEnd, weekStart.toString()));
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const ours = new Set(thisWeek.map(({ id }) => id));
  const members = new Map<string, string>();
  // An occurrence of last week still open is this week's too: it pairs as one of this week's. One
  // nobody has still pairs, so the one before it isn't joined to a later one; it carries nobody.
  const lastWeek = rows.flatMap((row): PlannedOccurrence[] => {
    const id = occurrenceId(row.taskId, Temporal.PlainDate.from(row.date));
    if (ours.has(id)) return [];
    if (row.memberId !== null) members.set(id, row.memberId);
    return [
      {
        id,
        task: row.taskId,
        date: Temporal.PlainDate.from(row.date),
        window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
      },
    ];
  });
  const carried = new Map<string, string>();
  for (const [first, next] of linkedPairs([...lastWeek, ...thisWeek], links)) {
    const member = members.get(first.id);
    if (member !== undefined && ours.has(next.id) && counts(first.id)) carried.set(next.id, member);
  }
  return carried;
}
