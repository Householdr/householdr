import type { Transaction } from '@householdr/db';
import { planWeek, type Absence, type AllocationMember, type PlanWeek } from '@householdr/domain';
import { balancesOf } from '../ledger/balances';
import type { Flags } from '../ports';
import { fairPortions } from './fair-portions';
import type { Planning } from './planning';
import { rotationOf } from './rotation';

// The members as the allocator sees them, for drafting a week and for allocating into a plan.

/**
 * The members as the allocator sees them (ADR-0001 §6–§7): their fair portion of the week, over
 * the days the household is at home (ADR-0005 §5); a child's birth date; their balance, which the
 * plan catches up on (ADR-0002 §3), as settled up to the week before last; and which of
 * the tasks `inPlan`, one for each occurrence in the week's whole plan, they had in the plans before.
 */
export async function membersOf(
  tx: Transaction,
  planning: Planning,
  week: PlanWeek,
  away: readonly Absence[],
  { inPlan, flags }: { inPlan: readonly string[]; flags: Flags },
): Promise<AllocationMember[]> {
  const portions = await fairPortions(tx, planning.calendar, week, away);
  // Up to the week before last: the week before this one is underway as it is drafted, and its work
  // counts from the draft after (ADR-0002 §3, clarification).
  const lastWeekStart = planWeek(week.start.subtract({ days: 1 }), planning.calendar).start;
  const balances = await balancesOf(tx, { before: lastWeekStart });
  const rotation = await rotationOf(tx, week, inPlan, flags);
  return portions.map(({ id, birthDate, availability, fairFraction }) => ({
    id,
    fairFraction,
    availability,
    ...(birthDate === undefined ? {} : { birthDate }),
    balance: balances.get(id) ?? 0,
    load: 0,
    ...rotation(id),
  }));
}
