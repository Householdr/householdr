import { completionCredits, completions, type Transaction } from '@householdr/db';
import { linkedPairs, type PairedOccurrence } from '@householdr/domain';
import { eq, inArray } from 'drizzle-orm';
import type { rulesByTask } from '../tasks/task-rules';

/** An occurrence of the plan re-allocating works in. */
interface Planned {
  /** Its id in the database. */
  stored: string;
  /** Its id for the allocator. */
  id: string;
  /** Who has it, as assigned. */
  memberId: string | null;
}

/**
 * Who has or did the occurrences of `plan` that a same-person link pairs with one of `affected` and
 * that aren't re-allocated with it (ADR-0001 §7, clarification): member ids by id of the affected
 * one, in the pairs' order. The links are worked out over `among`; a pair in two different plans
 * doesn't count. One that several did together is its assignee's if they are among them, and
 * otherwise nobody's in particular.
 */
export async function linkPartners(
  tx: Transaction,
  rules: Awaited<ReturnType<typeof rulesByTask>>,
  plan: readonly Planned[],
  affected: ReadonlySet<string>,
  among: readonly PairedOccurrence[],
): Promise<Map<string, string[]>> {
  const links = new Map(
    [...rules].flatMap(([id, { linkedTo }]) =>
      linkedTo === undefined ? [] : [[id, linkedTo] as const],
    ),
  );
  const staying = new Map(plan.flatMap((one) => (affected.has(one.id) ? [] : [[one.id, one]])));
  const pairs = linkedPairs(among, links).flatMap(([{ id: first }, { id: second }]) => {
    const [id, other] = affected.has(first) ? [first, second] : [second, first];
    const partner = staying.get(other);
    return affected.has(id) && partner ? [{ id, partner }] : [];
  });
  const partners = new Map<string, string[]>();
  if (pairs.length === 0) return partners;
  const credits = await tx
    .select({ stored: completions.occurrenceId, memberId: completionCredits.memberId })
    .from(completionCredits)
    .innerJoin(completions, eq(completions.id, completionCredits.completionId))
    .where(
      inArray(
        completions.occurrenceId,
        pairs.map(({ partner }) => partner.stored),
      ),
    );
  const creditsOf = Map.groupBy(credits, ({ stored }) => stored);
  for (const { id, partner } of pairs) {
    const doers = creditsOf.get(partner.stored)?.map(({ memberId }) => memberId);
    const member = doers ? whoOf(doers, partner.memberId) : partner.memberId;
    if (member !== null) partners.set(id, [...(partners.get(id) ?? []), member]);
  }
  return partners;
}

/** Which of `doers` a linked occurrence follows: the only one, or else the assignee. */
function whoOf(doers: readonly string[], assignee: string | null): string | null {
  const [first = null, ...more] = doers;
  if (more.length === 0) return first;
  return assignee !== null && doers.includes(assignee) ? assignee : null;
}
