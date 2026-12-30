import {
  assignments,
  households,
  inHousehold,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  scheduleDate,
  startedHouseholds,
  tasks,
  type Transaction,
} from '@householdr/db';
import { householdDate, isOverviewTime, overviewOf, type OverviewLater } from '@householdr/domain';
import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { eachHousehold } from '../households/each-household';
import { onlyMemberOf } from '../households/household-of-one';
import { isSinceLastDone, overviewTimes, ownDaysIn } from '../plans/own-days';
import { awayPeriodsOf, planningOf } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import type { HouseholdsContext } from '../households/context';
import { cannot } from './cannot';
import { overviewTimeOf } from './preferences';

/** What the daily overviews need: the database, the time and where errors are logged. */
type OverviewsContext = HouseholdsContext & { clock: Clock; logger: Logger };

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/** What an overview counts (ADR-0046): the occurrences for today, and what can wait. */
export interface Counted {
  today: string[];
  later: OverviewLater | null;
}

/**
 * What each of `who` has to do, as the daily overview counts it (ADR-0014 §2, clarification,
 * ADR-0046), by member, for those who have something: the open occurrences they have in the published
 * plan of this week that are for today, and apart from those the ones that can wait. In a household of
 * one, what nobody has is its member's to do (ADR-0036 §2). What came to them today without notice
 * counts from the next day on (§2, clarification).
 */
async function counts(
  tx: Transaction,
  who: readonly string[],
  now: Temporal.Instant,
): Promise<Map<string, Counted>> {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const today = householdDate(now, timeZone);
  const only = await onlyMemberOf(tx);
  const theirs = inArray(assignments.memberId, [...who]);
  const rows = await tx
    .select({
      id: occurrences.id,
      member: assignments.memberId,
      task: occurrences.taskId,
      timing: tasks.timing,
      onMiss: tasks.onMiss,
      sinceLastDone: isSinceLastDone,
      date: scheduleDate,
      windowStart: assignments.windowStart,
      windowEnd: assignments.windowEnd,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        eq(plans.status, 'published'),
        lte(plans.weekStart, today.toString()),
        gt(plans.weekEnd, today.toString()),
        only !== undefined && who.includes(only)
          ? or(theirs, isNull(assignments.memberId))
          : theirs,
        eq(occurrences.status, 'open'),
        sql`${assignments.unlistedOn} is distinct from ${today.toString()}`,
      ),
    );
  const [first] = rows;
  if (!first) return new Map();
  // One plan has today.
  const week = {
    start: Temporal.PlainDate.from(first.weekStart),
    end: Temporal.PlainDate.from(first.weekEnd),
  };
  const daysOf = await ownDaysIn(tx, week, timeZone);
  const away = await awayPeriodsOf(tx, {
    from: today,
    before: today.add({ days: 1 }),
    only,
  });
  const read = rows.flatMap((row) => {
    const member = row.member ?? only;
    return member === undefined
      ? []
      : [{ id: row.id, member, ...overviewTimes(row, week, timeZone, daysOf) }];
  });
  const found = new Map<string, Counted>();
  for (const [member, theirs] of Map.groupBy(read, (row) => row.member)) {
    const { today: due, later } = overviewOf(theirs, today, { timeZone, away });
    if (due.length > 0 || later) found.set(member, { today: due.map(({ id }) => id), later });
  }
  return found;
}

/**
 * What an overview tells `member` outside their list, by push or in the morning e-mail, as `counts`
 * has it. Nothing while they can't ("I can't today", ADR-0005 §3), as with a reminder
 * (ADR-0014 §2, clarification); alone, that holds nothing back, as it doesn't in the plan (ADR-0036
 * §2).
 */
export async function countToTell(
  tx: Transaction,
  member: string,
  now: Temporal.Instant,
): Promise<Counted | null> {
  if ((await cannot(tx, member, now)) && (await onlyMemberOf(tx)) !== member) return null;
  return (await counts(tx, [member], now)).get(member) ?? null;
}

/**
 * The household's members whose overview of today comes at `now`, each with what it counts: those
 * with an account who had none today, and have something to do.
 */
async function overviewsDue(tx: Transaction, now: Temporal.Instant) {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const people = await tx
    .select({ member: members.id, overviewAt: notificationPreferences.overviewAt })
    .from(members)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(isNotNull(members.accountId));
  const due = people.filter((row) => isOverviewTime(now, overviewTimeOf(row), timeZone));
  if (due.length === 0) return new Map<string, Counted>();
  const midnight = now.toZonedDateTimeISO(timeZone).startOfDay().toInstant();
  const had = await tx
    .select({ member: notifications.memberId })
    .from(notifications)
    .where(and(eq(notifications.kind, 'daily.overview'), gte(notifications.at, asDate(midnight))));
  const without = due
    .map(({ member }) => member)
    .filter((member) => !had.some((one) => one.member === member));
  if (without.length === 0) return new Map<string, Counted>();
  return counts(tx, without, now);
}

/**
 * Writes the daily overviews that come now, household by household (ADR-0014 §2, clarification): each
 * member's own, once a day, at the time they chose. It is in their list, in place of the one before;
 * whether it is pushed is decided as for any notification, and the morning e-mail counts for itself,
 * as it can come first (§5, clarification). One household's error doesn't keep the others' from
 * coming (`eachHousehold`).
 */
export async function writeDueOverviews(context: OverviewsContext) {
  const failure = { logger: context.logger, event: 'overviews.failed' };
  await eachHousehold(await startedHouseholds(context.db), failure, (householdId) =>
    inHousehold(context.db, householdId, async (tx) => {
      if ((await overviewsDue(tx, context.clock.now())).size === 0) return;
      // Read again under the lock, so that another worker's tick never writes one twice (CODE-19).
      await planningOf(tx, { lock: true });
      const now = context.clock.now();
      const due = await overviewsDue(tx, now);
      if (due.size === 0) return;
      // A member's list keeps their newest alone.
      await tx
        .delete(notifications)
        .where(
          and(
            eq(notifications.kind, 'daily.overview'),
            inArray(notifications.memberId, [...due.keys()]),
          ),
        );
      await tx.insert(notifications).values(
        Array.from(due, ([memberId, { today, later }]) => ({
          householdId,
          memberId,
          kind: 'daily.overview' as const,
          at: asDate(now),
          reminded: today,
          later: later && { ...later, by: later.by.toString() },
          pushAfter: asDate(now),
          emailAfter: null,
        })),
      );
    }),
  );
}

/**
 * What the push of member `member`'s overview made at `notifiedAt` counts as it goes out at `now`,
 * which can be later, such as after quiet hours: what is still to do then. Null, so no push, once
 * that is nothing, once its day is over, or while they can't.
 */
export async function overviewNow(
  tx: Transaction,
  {
    member,
    notifiedAt,
    timeZone,
  }: { member: string; notifiedAt: Temporal.Instant; timeZone: string },
  now: Temporal.Instant,
): Promise<Counted | null> {
  if (!householdDate(notifiedAt, timeZone).equals(householdDate(now, timeZone))) return null;
  return countToTell(tx, member, now);
}
