import {
  closedHouseholds,
  households,
  inHousehold,
  members,
  nextVersion,
  openHouseholds,
  profileGuardians,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';
import { detachConsents } from './parental-consent';

/**
 * Deletes from household `householdId` the name of every former member who shows as "Former member"
 * and whom nobody can show by name any more: they had an account, and none is kept that could change
 * the choice (ADR-0012 §5, ADR-0018 §2, clarifications). One who never had an account keeps it until
 * a head deletes the profile (ADR-0012 §6, clarification). Without its name a profile counts as
 * deleted, so a consent record about it is detached with the name, and its year starts, and a child's
 * guardians have nothing left to guard. Returns how many names went. Its caller holds the household,
 * as its lock comes before a member's.
 */
export async function forgetFormerNames(
  tx: Transaction,
  now: Temporal.Instant,
  householdId: string,
): Promise<number> {
  const forgotten = await tx
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        isNotNull(members.leftAt),
        eq(members.showsName, false),
        eq(members.hadAccount, true),
        isNull(members.formerAccountId),
        ne(members.name, ''),
      ),
    )
    .for('update');
  for (const { id } of forgotten) {
    await detachConsents(tx, now, { householdId, memberId: id });
    await tx
      .update(members)
      .set({ name: '', version: nextVersion(members) })
      .where(eq(members.id, id));
    await tx.delete(profileGuardians).where(eq(profileGuardians.memberId, id));
  }
  return forgotten.length;
}

/**
 * Does `forgetFormerNames` in every household, closed ones included, for the names that no account's
 * deletion takes along: of someone whose account was unlinked before a head removed them, and from
 * before names were deleted. Returns how many went. Running twice deletes nothing more (CODE-19), and
 * one household's error doesn't keep the others' from being deleted (`eachHousehold`).
 */
export async function deleteFormerNames(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
): Promise<number> {
  const { db, clock, logger } = context;
  const all = [...(await openHouseholds(db)), ...(await closedHouseholds(db))];
  let count = 0;
  await eachHousehold(all, { logger, event: 'former-names.failed' }, async (householdId) => {
    count += await inHousehold(db, householdId, async (tx) => {
      // As the planning lock (`planningOf`), but one deleted since it was listed is no error.
      const [found] = await tx.select({ id: households.id }).from(households).for('no key update');
      return found ? forgetFormerNames(tx, clock.now(), householdId) : 0;
    });
  });
  return count;
}
