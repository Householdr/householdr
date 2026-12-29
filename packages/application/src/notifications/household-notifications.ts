import { households, inHousehold, notifications, plans } from '@householdr/db';
import { can, pastDay, type PastDay } from '@householdr/domain';
import { and, desc, eq } from 'drizzle-orm';
import type { HouseholdContext } from '../households/context';
import type { Flags } from '../ports';
import { thisWeek } from '../shares/member-share';
import { aboutEach, type NotificationAbout } from './about';
import { isReleased } from './released';

/**
 * A notification in the member's list (ADR-0014 §7, clarification): what happened and what it is
 * about, which the page puts in the reader's words (§6).
 */
export interface HouseholdNotification {
  id: string;
  about: NotificationAbout;
  /** The day it came, in the household's time zone. */
  day: Temporal.PlainDate;
  /** How long ago that day was, never finer than the day (ADR-0008 §6, ADR-0018 §3). */
  when: PastDay;
}

type HouseholdNotificationsResult =
  | { ok: true; household: string; notifications: HouseholdNotification[] }
  | { ok: false; error: 'not-allowed' };

/**
 * The member's own notifications from the household, newest first, which nobody else sees
 * (ADR-0014 §7, clarification), with the household's name, since each names where it comes from
 * (§3): those of kinds released so far (CODE-20). What is older than 90 days is gone already (§7).
 */
export async function householdNotifications(
  context: HouseholdContext & { flags: Flags },
): Promise<HouseholdNotificationsResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { today, calendar } = await thisWeek(tx, context);
    const [household] = await tx.select({ name: households.name }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const rows = await tx
      .select({
        id: notifications.id,
        memberId: notifications.memberId,
        kind: notifications.kind,
        at: notifications.at,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        swapId: notifications.swapId,
        changed: notifications.changed,
        reminded: notifications.reminded,
        later: notifications.later,
        subjectId: notifications.subjectId,
      })
      .from(notifications)
      // One about a plan goes with it (`notifications_plan`); one about the membership has none.
      .leftJoin(
        plans,
        and(
          eq(plans.householdId, notifications.householdId),
          eq(plans.weekStart, notifications.week),
        ),
      )
      .where(eq(notifications.memberId, context.member.id))
      .orderBy(desc(notifications.at), desc(notifications.id));
    const released = rows.filter(({ kind }) => isReleased(kind, context.flags));
    const list = (await aboutEach(tx, released, context.clock.now())).map(({ id, at, about }) => {
      const day = Temporal.Instant.fromEpochMilliseconds(at.getTime())
        .toZonedDateTimeISO(calendar.timeZone)
        .toPlainDate();
      return { id, about, day, when: pastDay(day, today, calendar) };
    });
    return { ok: true as const, household: household.name, notifications: list };
  });
}
