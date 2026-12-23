import {
  assignments,
  households,
  inHousehold,
  members,
  notifications,
  occurrences,
  openHouseholds,
} from '@householdr/db';
import { householdDate } from '@householdr/domain';
import { and, isNotNull, lt, lte } from 'drizzle-orm';
import type { HouseholdsContext } from '../households/context';
import type { Clock } from '../ports';
import { listsReminders, type MorningEmailContext } from './morning-email';

/** How long an in-app notification is kept (ADR-0014 §7, ADR-0012 §5). */
const kept = Temporal.Duration.from({ hours: 90 * 24 });

/**
 * Deletes the in-app notifications created more than 90 days ago, household by household (ADR-0014
 * §7, clarification), in every household not closed: one still in setup has none about a plan, but
 * may have one about its membership (ADR-0007 §2). Running twice deletes nothing more (CODE-19).
 */
export async function deleteExpiredNotifications(context: HouseholdsContext & { clock: Clock }) {
  const before = new Date(context.clock.now().subtract(kept).epochMilliseconds);
  for (const householdId of await openHouseholds(context.db)) {
    await inHousehold(context.db, householdId, (tx) =>
      tx.delete(notifications).where(lt(notifications.at, before)),
    );
  }
}

/**
 * Forgets, household by household, what the morning e-mails' lists of the day's reminders no longer
 * need (ADR-0014 §5, clarification, ADR-0012 §1): for whom one listed an occurrence whose window
 * has closed, which assignments a day now over left out, and, while the lists aren't released, when
 * each member's next was to come, so that they start again with a first one. Running twice forgets
 * nothing more (CODE-19).
 */
export async function forgetListedReminders(
  context: HouseholdsContext & Pick<MorningEmailContext, 'clock' | 'flags'>,
) {
  const now = context.clock.now();
  for (const householdId of await openHouseholds(context.db)) {
    await inHousehold(context.db, householdId, async (tx) => {
      const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
      if (!household) return;
      await tx
        .update(occurrences)
        .set({ listedFor: null })
        .where(
          and(
            isNotNull(occurrences.listedFor),
            lte(occurrences.windowEnd, new Date(now.epochMilliseconds)),
          ),
        );
      await tx
        .update(assignments)
        .set({ unlistedOn: null })
        .where(lt(assignments.unlistedOn, householdDate(now, household.timeZone).toString()));
      if (listsReminders(context)) return;
      await tx
        .update(members)
        .set({ remindersEmailAfter: null })
        .where(isNotNull(members.remindersEmailAfter));
    });
  }
}
