import { closedHouseholds, households, inHousehold } from '@householdr/db';
import { and, eq, lt } from 'drizzle-orm';
import type { Clock, Logger } from '../ports';
import type { HouseholdsContext } from './context';
import { eachHousehold } from './each-household';
import { detachConsents } from './parental-consent';

/** How long a household is kept once it is closed (ADR-0012 §6, ADR-0018 §2, clarifications). */
const kept = Temporal.Duration.from({ hours: 14 * 24 });

/**
 * Deletes the households that closed more than 14 days ago, with everything in them except the
 * consent records, which are detached from the children's profiles and kept for their year (ADR-0012
 * §5, §6, ADR-0018 §2, clarifications). The accounts of its members aren't the household's, so they
 * stay. Running twice deletes nothing more (CODE-19). One household's error undoes that household's
 * deletion alone, and doesn't keep the others from being deleted (`eachHousehold`).
 */
export async function deleteClosedHouseholds(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const now = context.clock.now();
  const before = new Date(now.subtract(kept).epochMilliseconds);
  const failure = { logger: context.logger, event: 'closed-households.failed' };
  await eachHousehold(await closedHouseholds(context.db), failure, (householdId) =>
    inHousehold(context.db, householdId, async (tx) => {
      // The household first, as the planning lock's order asks (`planningOf`), and as strongly as
      // deleting it will: taking more later could deadlock. It waits for a change under way, and
      // then finds the household only if it is still closed that long.
      const [due] = await tx
        .select({ id: households.id })
        .from(households)
        .where(and(eq(households.id, householdId), lt(households.closedAt, before)))
        .for('update');
      if (!due) return;
      await detachConsents(tx, now, { householdId });
      // The rest of the household's rows go with it.
      await tx.delete(households).where(eq(households.id, householdId));
    }),
  );
}
