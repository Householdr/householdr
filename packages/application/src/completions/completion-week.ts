import { completionCredits, members, type Transaction } from '@householdr/db';
import { householdDate, planWeek, type Member } from '@householdr/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { byShownName, isCurrentMember, shownName } from '../households/former-members';
import { planningOf } from '../plans/planning';

// What completing, undoing and approving read.

/**
 * The household's date at `now`, and the plan week it is in: the week whose published plan
 * occurrences are done from, and within which a completion is undone (ADR-0006 §4).
 */
export async function thisPlanWeek(tx: Transaction, now: Temporal.Instant) {
  const { calendar } = await planningOf(tx);
  const today = householdDate(now, calendar.timeZone);
  return { today, ...planWeek(today, calendar) };
}

/**
 * Whether `today` is in the plan week of a stored plan, from `weekStart` up to `weekEnd`, as
 * `YYYY-MM-DD`: a completion done in it is undone within it (ADR-0006 §4).
 */
export function inPlanWeek(
  plan: { weekStart: string; weekEnd: string },
  today: Temporal.PlainDate,
) {
  return (
    Temporal.PlainDate.compare(Temporal.PlainDate.from(plan.weekStart), today) <= 0 &&
    Temporal.PlainDate.compare(today, Temporal.PlainDate.from(plan.weekEnd)) < 0
  );
}

/** The members completion `completionId` credits, in the order of the names they show: none for a former member. */
export function creditedMembers(tx: Transaction, completionId: string) {
  return tx
    .select({ id: members.id, name: shownName() })
    .from(completionCredits)
    .innerJoin(members, eq(members.id, completionCredits.memberId))
    .where(eq(completionCredits.completionId, completionId))
    .orderBy(...byShownName());
}

/**
 * The current members among `ids`, as permissions see them, and whether a head approves what they do
 * (ADR-0006 §4).
 */
export async function membersOf(
  tx: Transaction,
  ids: readonly string[],
): Promise<(Member & { needsApproval: boolean })[]> {
  const rows = await tx
    .select({
      id: members.id,
      role: members.role,
      accountId: members.accountId,
      needsApproval: members.needsApproval,
    })
    .from(members)
    .where(and(inArray(members.id, [...ids]), isCurrentMember));
  // Their own second factor plays no part in what others may do for them.
  return rows.map(({ accountId, ...row }) => ({
    ...row,
    hasAccount: accountId !== null,
    twoFactor: false,
  }));
}
