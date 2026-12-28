import {
  assignments,
  households,
  inHousehold,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  startedHouseholds,
  tasks,
  type Transaction,
} from '@householdr/db';
import { householdDate, isOverviewTime, overviewOf } from '@householdr/domain';
import { and, eq, gt, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import { eachHousehold } from '../households/each-household';
import { onlyMemberOf } from '../households/household-of-one';
import { awayPeriodsOf, planningOf } from '../plans/planning';
import type { Clock, Flags, Logger } from '../ports';
import type { HouseholdsContext } from '../households/context';
import { overviewTimeOf } from './preferences';

/** What the daily overviews need: the database, the time, the flags and where errors are logged. */
type OverviewsContext = HouseholdsContext & { clock: Clock; flags: Flags; logger: Logger };

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/**
 * What each of `who` has to do today, as the daily overview counts it (ADR-0014 §2, clarification):
 * the open occurrences they have in the published plan of this week that are for today, by member.
 * For an e-mail, without what came to them today without notice, as nothing e-mails them that
 * (§2, clarification of what a leave moves).
 */
export async function tasksToday(
  tx: Transaction,
  who: readonly string[],
  { now, flags, byEmail = false }: { now: Temporal.Instant; flags: Flags; byEmail?: boolean },
): Promise<Map<string, string[]>> {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const today = householdDate(now, timeZone);
  const rows = await tx
    .select({
      id: occurrences.id,
      member: assignments.memberId,
      timing: tasks.timing,
      date: occurrences.date,
      start: occurrences.windowStart,
      end: occurrences.windowEnd,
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
        inArray(assignments.memberId, [...who]),
        eq(occurrences.status, 'open'),
        byEmail ? sql`${assignments.unlistedOn} is distinct from ${today.toString()}` : undefined,
      ),
    );
  if (rows.length === 0) return new Map();
  const away = await awayPeriodsOf(tx, {
    from: today,
    before: today.add({ days: 1 }),
    only: await onlyMemberOf(tx, flags),
  });
  const read = rows.flatMap(({ member, timing, date, start, end, id }) => {
    if (member === null) return [];
    const setTimes = timing === 'fixed' ? { start: asInstant(start), end: asInstant(end) } : null;
    return [{ id, member, setTimes, date: Temporal.PlainDate.from(date) }];
  });
  const theirs = Map.groupBy(overviewOf(read, today, { timeZone, away }), ({ member }) => member);
  return new Map(Array.from(theirs, ([member, each]) => [member, each.map(({ id }) => id)]));
}

/**
 * The household's members whose overview of today comes at `now`, each with what it counts: those
 * with an account who had none today, and have something to do.
 */
async function overviewsDue(tx: Transaction, now: Temporal.Instant, flags: Flags) {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const people = await tx
    .select({ member: members.id, overviewAt: notificationPreferences.overviewAt })
    .from(members)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(isNotNull(members.accountId));
  const due = people.filter((row) => isOverviewTime(now, overviewTimeOf(row), timeZone));
  if (due.length === 0) return new Map<string, string[]>();
  const midnight = now.toZonedDateTimeISO(timeZone).startOfDay().toInstant();
  const had = await tx
    .select({ member: notifications.memberId })
    .from(notifications)
    .where(and(eq(notifications.kind, 'daily.overview'), gte(notifications.at, asDate(midnight))));
  const without = due
    .map(({ member }) => member)
    .filter((member) => !had.some((one) => one.member === member));
  if (without.length === 0) return new Map<string, string[]>();
  return tasksToday(tx, without, { now, flags });
}

/**
 * Writes the daily overviews that come now, household by household, once they are released (ADR-0014
 * §2, clarification; CODE-20): each member's own, once a day, at the time they chose. It is in their
 * list; whether it is pushed is decided as for any notification, and the morning e-mail counts for
 * itself, as it can come first (§5, clarification). One household's error doesn't keep the others'
 * from coming (`eachHousehold`).
 */
export async function writeDueOverviews(context: OverviewsContext) {
  if (!context.flags.isOn('daily-overview')) return;
  const failure = { logger: context.logger, event: 'overviews.failed' };
  await eachHousehold(await startedHouseholds(context.db), failure, (householdId) =>
    inHousehold(context.db, householdId, async (tx) => {
      if ((await overviewsDue(tx, context.clock.now(), context.flags)).size === 0) return;
      // Read again under the lock, so that another worker's tick never writes one twice (CODE-19).
      await planningOf(tx, { lock: true });
      const now = context.clock.now();
      const due = await overviewsDue(tx, now, context.flags);
      if (due.size === 0) return;
      await tx.insert(notifications).values(
        Array.from(due, ([memberId, counted]) => ({
          householdId,
          memberId,
          kind: 'daily.overview' as const,
          at: asDate(now),
          reminded: counted,
          pushAfter: asDate(now),
          emailAfter: null,
        })),
      );
    }),
  );
}

/**
 * What the push of member `member`'s overview made at `notifiedAt` counts as it goes out at `now`,
 * which can be later, such as after quiet hours: what is still to do then. None, so no push, once
 * that is nothing, or once its day is over.
 */
export async function overviewNow(
  tx: Transaction,
  {
    member,
    notifiedAt,
    timeZone,
  }: { member: string; notifiedAt: Temporal.Instant; timeZone: string },
  now: Temporal.Instant,
  flags: Flags,
): Promise<string[]> {
  if (!householdDate(notifiedAt, timeZone).equals(householdDate(now, timeZone))) return [];
  return (await tasksToday(tx, [member], { now, flags })).get(member) ?? [];
}
