import { households, type Transaction } from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { inArray, lt } from 'drizzle-orm';
import type { Clock } from '../ports';

/** The day, in UTC, that the days accounts and households were last used are kept in (ADR-0012 §2). */
export const utcDay = (clock: Clock) => householdDate(clock.now(), 'UTC').toString();

/**
 * Keeps that the household of `tx` was opened today, once a day (ADR-0012 §2, §5, clarifications).
 * It announces nothing, as nobody may see it (SEC-11). While something else holds the household, such
 * as its planning, it doesn't make the page wait: the next request keeps the day.
 */
export async function keepOpened(tx: Transaction, clock: Clock) {
  const today = utcDay(clock);
  await tx
    .update(households)
    .set({ lastOpenedOn: today })
    .where(
      inArray(
        households.id,
        tx
          .select({ id: households.id })
          .from(households)
          .where(lt(households.lastOpenedOn, today))
          .for('no key update', { skipLocked: true }),
      ),
    );
}
