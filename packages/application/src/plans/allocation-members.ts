import type { Transaction } from '@householdr/db';
import { planWeek, type Absence, type AllocationMember, type PlanWeek } from '@householdr/domain';
import { balancesOf } from '../ledger/balances';
import { fairPortions } from './fair-portions';
import type { Planning } from './planning';
import { hadTwiceOf } from './rotation';

// The members as the allocator sees them, for drafting a week and for allocating into a plan.

/**
 * The members as the allocator sees them (ADR-0001 §6–§7): their fair portion of the week, over
 * the days the household is at home (ADR-0005 §5); a child's birth date; their balance, which the
 * plan catches up on (ADR-0002 §3), as settled up to the week before last; and which
 * of the tasks `inPlan`, one for each occurrence that is work of the week, they had the last two times
 * (ADR-0040 §1).
 */
export async function membersOf(
  tx: Transaction,
  planning: Planning,
  week: PlanWeek,
  away: readonly Absence[],
  inPlan: readonly string[],
  /** In a household of one (ADR-0036 §2). */
  only: string | undefined,
): Promise<AllocationMember[]> {
  const portions = await fairPortions(tx, planning.calendar, week, away, { only });
  // Up to the week before last: the week before this one is underway as it is drafted, and its work
  // counts from the draft after (ADR-0002 §3, clarification).
  const lastWeekStart = planWeek(week.start.subtract({ days: 1 }), planning.calendar).start;
  const balances = await balancesOf(tx, { before: lastWeekStart });
  const hadTwice = await hadTwiceOf(tx, week, inPlan);
  return portions.map(({ id, birthDate, availability, fairFraction }) => ({
    id,
    fairFraction,
    availability,
    ...(birthDate === undefined ? {} : { birthDate }),
    balance: balances.get(id) ?? 0,
    load: 0,
    hadTwice: hadTwice(id),
  }));
}
