import {
  assignments,
  inHousehold,
  members,
  notifications,
  occurrences,
  openHouseholds,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { isNotNull, lt, lte } from 'drizzle-orm';
import { flagsFor } from '../flags/values';
import type { HouseholdsContext } from '../households/context';
import { eachHousehold } from '../households/each-household';
import { planningOf } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { listsTheDay, type MorningEmailContext } from './morning-email';
import { forgetTold } from './reminders';

/** How long an in-app notification is kept (ADR-0014 §7, ADR-0012 §5). */
const kept = Temporal.Duration.from({ hours: 90 * 24 });

/**
 * Deletes the in-app notifications created more than 90 days ago, household by household (ADR-0014
 * §7, clarification), in every household not closed: one still in setup has none about a plan, but
 * may have one about its membership (ADR-0007 §2). Running twice deletes nothing more (CODE-19).
 * One household's error doesn't keep the others' from being deleted (`eachHousehold`).
 */
export async function deleteExpiredNotifications(
  context: HouseholdsContext & { clock: Clock; logger: Logger },
) {
  const before = new Date(context.clock.now().subtract(kept).epochMilliseconds);
  const failure = { logger: context.logger, event: 'expired-notifications.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, async (householdId) => {
    await inHousehold(context.db, householdId, (tx) =>
      tx.delete(notifications).where(lt(notifications.at, before)),
    );
  });
}

/**
 * Forgets, household by household, what the morning e-mails' lists of the day's reminders no longer
 * need (ADR-0014 §5, clarification, ADR-0012 §1): for whom one listed an occurrence whose window has
 * closed, or for whom its reminders were decided, which assignments a day now over left out, and,
 * while morning e-mails are switched off, when each member's next was to come, so that they start
 * again with a first one; and of which plan a member had a summary, once it is too late for another
 * (§2, clarification). Running twice forgets nothing more (CODE-19), and one household's error
 * doesn't keep the others' from being forgotten.
 */
export async function forgetListedReminders(
  context: HouseholdsContext & Pick<MorningEmailContext, 'clock' | 'flags'> & { logger: Logger },
) {
  const failure = { logger: context.logger, event: 'expired-lists.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, async (householdId) => {
    await inHousehold(context.db, householdId, async (tx) => {
      const { calendar } = await planningOf(tx, { lock: true });
      const now = context.clock.now();
      await forgetTold(tx, lte(occurrences.windowEnd, new Date(now.epochMilliseconds)));
      await tx
        .update(assignments)
        .set({ unlistedOn: null })
        .where(lt(assignments.unlistedOn, householdDate(now, calendar.timeZone).toString()));
      await tx
        .update(members)
        .set({ weekSummaryOf: null, weekSummaryRetryAfter: null })
        // A plan it is too late for by now, whatever came of it.
        .where(lte(members.weekSummaryOf, new Date(now.subtract({ hours: 24 }).epochMilliseconds)));
      if (listsTheDay({ flags: flagsFor(context.flags, householdId) })) return;
      await tx
        .update(members)
        .set({ remindersEmailAfter: null })
        .where(isNotNull(members.remindersEmailAfter));
    });
  });
}
