import { inHousehold, members, type Transaction } from '@householdr/db';
import { isHouseholdOfOne } from '@householdr/domain';
import { defaultFlags } from '../flags/values';
import type { Flags } from '../ports';
import { isCurrentMember } from './former-members';
import type { HouseholdContext } from './membership';

/**
 * The household's only member now, while it is a household of one: worked out each time and stored
 * nowhere (ADR-0036 §1). Undefined in any other household, and while the release flag is off.
 */
export async function onlyMemberOf(
  tx: Transaction,
  flags: Flags = defaultFlags,
): Promise<string | undefined> {
  if (!flags.isOn('household-of-one')) return undefined;
  const current = await tx.select({ id: members.id }).from(members).where(isCurrentMember).limit(2);
  return isHouseholdOfOne(current.length) ? current[0]?.id : undefined;
}

/** Whether the member's household is a household of one, for the pages (ADR-0036 §2). */
export async function livesAlone(context: HouseholdContext): Promise<boolean> {
  const only = await inHousehold(context.db, context.householdId, (tx) =>
    onlyMemberOf(tx, context.flags),
  );
  return only !== undefined;
}
