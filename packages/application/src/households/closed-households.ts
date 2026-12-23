import { closedHouseholds, households, inHousehold } from '@householdr/db';
import { eq } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import { closingOf, deletedAt, standsStillSince, stoodStillAt } from './closing';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';
import { detachConsents } from './parental-consent';

/**
 * Deletes the households whose 14 days since they closed are over, with everything in them except the
 * consent records, which are detached from the children's profiles and kept for their year (ADR-0012
 * §5, §6, ADR-0018 §2, clarifications). The accounts of its members aren't the household's, so they
 * stay. While those days stand still, it only notes since when, and once they go on, it adds that
 * time (`standsStillSince`). Running twice deletes nothing more (CODE-19). One household's error
 * undoes that household's deletion alone, and doesn't keep the others from being deleted
 * (`eachHousehold`).
 */
export async function deleteClosedHouseholds(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const now = context.clock.now();
  const failure = { logger: context.logger, event: 'closed-households.failed' };
  await eachHousehold(await closedHouseholds(context.db), failure, (householdId) =>
    inHousehold(context.db, householdId, async (tx) => {
      // The household first, as the planning lock's order asks (`planningOf`), and as strongly as
      // deleting it will: taking more later could deadlock. It waits for a change under way, and
      // then finds whether it is still closed.
      await tx.select({ id: households.id }).from(households).for('update');
      const closing = await closingOf(tx);
      if (!closing) return;
      const stoppedAt = await standsStillSince(tx, context.clock, closing);
      if (stoppedAt || closing.stoppedAt) {
        // The days that stood still are added once they go on.
        await tx
          .update(households)
          .set(
            stoppedAt
              ? { deletionStoppedAt: stoppedAt }
              : { deletionStoppedAt: null, deletionStoodStill: stoodStillAt(closing, now) },
          );
      }
      if (stoppedAt || Temporal.Instant.compare(deletedAt(closing, now), now) >= 0) return;
      await detachConsents(tx, now, { householdId });
      // The rest of the household's rows go with it.
      await tx.delete(households).where(eq(households.id, householdId));
    }),
  );
}
