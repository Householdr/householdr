import { deletedProfileHouseholds, inHousehold, parentalConsents } from '@householdr/db';
import { and, isNull, lt } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';

/**
 * How long a consent record is kept once the child's profile and account are gone (ADR-0012 §5).
 */
const kept = Temporal.Duration.from({ years: 1 });

/**
 * Deletes the consent records whose child's profile and account were both gone more than a year
 * ago, household by household (ADR-0012 §5, clarifications). The year is a calendar one, in UTC, to
 * the moment. The record of a profile that is still there has no such moment, so it always stays,
 * as does one of a child's account that is (`startYearOf` moves the moment when that goes). Running
 * twice deletes nothing more (CODE-19). One household's error doesn't keep the others' from being
 * deleted (`eachHousehold`).
 */
export async function deleteExpiredConsents(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const yearAgo = context.clock.now().toZonedDateTimeISO('UTC').subtract(kept);
  const before = new Date(yearAgo.epochMilliseconds);
  const failure = { logger: context.logger, event: 'expired-consents.failed' };
  await eachHousehold(await deletedProfileHouseholds(context.db), failure, async (householdId) => {
    await inHousehold(context.db, householdId, (tx) =>
      tx
        .delete(parentalConsents)
        .where(
          and(
            lt(parentalConsents.profileDeletedAt, before),
            isNull(parentalConsents.childAccountId),
          ),
        ),
    );
  });
}
