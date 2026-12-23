import { deletedProfileHouseholds, inHousehold, parentalConsents } from '@householdr/db';
import { lt } from 'drizzle-orm';
import type { Clock } from '../ports';
import type { HouseholdsContext } from './context';

/** How long a consent record is kept once the child's profile is deleted (ADR-0012 §5). */
const kept = Temporal.Duration.from({ years: 1 });

/**
 * Deletes the consent records of profiles that were deleted more than a year ago, household by
 * household (ADR-0012 §5, clarifications). The year is a calendar one, in UTC, to the moment. The
 * record of a profile that is still there has no such moment, so it always stays. Running twice
 * deletes nothing more (CODE-19).
 */
export async function deleteExpiredConsents(context: HouseholdsContext & { clock: Clock }) {
  const yearAgo = context.clock.now().toZonedDateTimeISO('UTC').subtract(kept);
  const before = new Date(yearAgo.epochMilliseconds);
  for (const householdId of await deletedProfileHouseholds(context.db)) {
    await inHousehold(context.db, householdId, (tx) =>
      tx.delete(parentalConsents).where(lt(parentalConsents.profileDeletedAt, before)),
    );
  }
}
