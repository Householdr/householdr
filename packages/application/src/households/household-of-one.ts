import { inHousehold, members, type Transaction } from '@householdr/db';
import { isHouseholdOfOne } from '@householdr/domain';
import { isCurrentMember } from './former-members';
import type { HouseholdContext } from './context';

/**
 * The household's only member now, while it is a household of one: worked out each time and stored
 * nowhere (ADR-0036 §1). Undefined in any other household.
 */
export async function onlyMemberOf(tx: Transaction): Promise<string | undefined> {
  const current = await tx.select({ id: members.id }).from(members).where(isCurrentMember).limit(2);
  return isHouseholdOfOne(current.length) ? current[0]?.id : undefined;
}

/** Whether the member's household is a household of one, for the pages (ADR-0036 §2). */
export async function livesAlone(context: HouseholdContext): Promise<boolean> {
  const only = await inHousehold(context.db, context.householdId, (tx) => onlyMemberOf(tx));
  return only !== undefined;
}
