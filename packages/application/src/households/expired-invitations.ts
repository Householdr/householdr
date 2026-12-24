import { closedHouseholds, inHousehold, invitations, openHouseholds } from '@householdr/db';
import { lte } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';

/** How long an invitation is kept after it expired (ADR-0012 §5). */
const kept = Temporal.Duration.from({ hours: 7 * 24 });

/**
 * Deletes the invitations that expired 7 days ago, in every household, closed ones included, and
 * returns how many (ADR-0012 §5). One that is used, revoked or replaced goes at once. Running twice
 * deletes nothing more (CODE-19), and one household's error doesn't keep the others' from being
 * deleted (`eachHousehold`).
 */
export async function deleteExpiredInvitations(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
): Promise<number> {
  const { db, clock, logger } = context;
  const before = new Date(clock.now().subtract(kept).epochMilliseconds);
  const all = [...(await openHouseholds(db)), ...(await closedHouseholds(db))];
  let count = 0;
  await eachHousehold(all, { logger, event: 'expired-invitations.failed' }, async (householdId) => {
    const { rowCount } = await inHousehold(db, householdId, (tx) =>
      tx.delete(invitations).where(lte(invitations.expiresAt, before)),
    );
    count += rowCount ?? 0;
  });
  return count;
}
