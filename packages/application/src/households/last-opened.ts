import { households, members, type Transaction } from '@householdr/db';
import { householdDate, inactivityDays } from '@householdr/domain';
import { inArray, isNotNull, lt } from 'drizzle-orm';
import type { Clock } from '../ports';

/** The day, in UTC, that the days accounts and households were last used are kept in (ADR-0012 §2). */
export const utcDay = (clock: Clock) => householdDate(clock.now(), 'UTC').toString();

/** Today and the days that count for inactivity then (`inactivityDays`), in UTC, as they are kept. */
export function inactivityOn(clock: Clock) {
  const today = householdDate(clock.now(), 'UTC');
  const { inactiveSince, deletionDay, warnAgainSince } = inactivityDays(today);
  return {
    today: today.toString(),
    inactiveSince: inactiveSince.toString(),
    deletionDay: deletionDay.toString(),
    warnAgainSince: warnAgainSince.toString(),
  };
}

/**
 * Keeps that the household of `tx` was opened today, once a day, and forgets any warning that it
 * would be deleted (ADR-0012 §2, §5, clarifications).
 * It announces nothing, as nobody may see it (SEC-11). While something else holds the household, such
 * as its planning, it doesn't make the page wait: the next request keeps the day.
 */
export async function keepOpened(tx: Transaction, clock: Clock) {
  const today = utcDay(clock);
  const kept = await tx
    .update(households)
    .set({ lastOpenedOn: today, warningQueuedOn: null })
    .where(
      inArray(
        households.id,
        tx
          .select({ id: households.id })
          .from(households)
          .where(lt(households.lastOpenedOn, today))
          .for('no key update', { skipLocked: true }),
      ),
    )
    .returning({ id: households.id });
  // Nobody was told of a deletion of any but a household unopened until now.
  if (kept.length === 0) return;
  await tx.update(members).set({ deletionDay: null }).where(isNotNull(members.deletionDay));
}
