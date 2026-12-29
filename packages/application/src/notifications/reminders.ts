import {
  accountHouseholds,
  assignments,
  households,
  inHousehold,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  profileGuardians,
  queueJob,
  startedHouseholds,
  tasks,
  unavailabilities,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import {
  channelsFor,
  dueReminders,
  earlyReminders,
  householdDate,
  remindedInstead,
  reminderPushTimes,
  type HouseholdReminders,
} from '@householdr/domain';
import {
  and,
  arrayContains,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { eachHousehold } from '../households/each-household';
import { isCurrentMember } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { awayPeriodsOf, planningOf } from '../plans/planning';
import type { Logger } from '../ports';
import { quietHoursOf, savedOf } from './preferences';
import type { PushDeliveryContext } from './push-context';
import { isReleased } from './released';
import { workingPush } from './working-push';

/**
 * How far ahead windows are read: today's last reminder is up to 25 hours off, and quiet hours put
 * one up to a day before its window opens (ADR-0014 §4, clarification).
 */
const ahead = Temporal.Duration.from({ hours: 72 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/**
 * The household's reminders, with the assignment that gives each occurrence to whoever has it, and
 * the day whose morning e-mail leaves it out, if any.
 */
interface PlannedReminders extends HouseholdReminders {
  occurrences: (HouseholdReminders['occurrences'][number] & {
    assignment: string;
    unlistedOn: string | null;
  })[];
}

/**
 * What the household's reminders depend on at `now` (ADR-0014 §4, clarifications): the fixed
 * tasks' occurrences in its published plans whose window hasn't closed, each with whoever has it
 * now (alone, what nobody has is its member's, ADR-0036 §2), and in which assignment; the members with an account, with their quiet hours; those without
 * one who have an occurrence, with who gets their reminders (§2, clarification); and when the last "I
 * can't today" of each ends or ended, if any (ADR-0005 §3): not one that ended over a day ago,
 * before any notification whose push may still go out. An occurrence carried over is in two
 * plans: it is done from the later one once that week has begun, and from the first until then
 * (ADR-0002 §2, ADR-0006 §4). A task is fixed as it is now: one planned for any time that week and
 * given set times since is reminded of by its window in the plan, the week's.
 */
export async function remindersOf(
  tx: Transaction,
  now: Temporal.Instant,
): Promise<PlannedReminders> {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const hasBegun = lte(plans.weekStart, householdDate(now, timeZone).toString());
  const rows = await tx
    .selectDistinctOn([occurrences.id], {
      id: occurrences.id,
      assignment: assignments.id,
      unlistedOn: assignments.unlistedOn,
      start: occurrences.windowStart,
      end: occurrences.windowEnd,
      status: occurrences.status,
      settled: occurrences.settledReminders,
      settledFor: occurrences.settledFor,
      member: assignments.memberId,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        eq(plans.status, 'published'),
        eq(tasks.timing, 'fixed'),
        gt(occurrences.windowEnd, asDate(now)),
        lte(occurrences.windowStart, asDate(now.add(ahead))),
      ),
    )
    // Once: from the latest plan whose week has begun, or else from the first.
    .orderBy(
      asc(occurrences.id),
      desc(hasBegun),
      desc(sql`case when ${hasBegun} then ${plans.weekStart} end`),
      asc(plans.weekStart),
    );
  if (rows.length === 0) {
    return { timeZone, awayPeriods: [], members: [], through: [], occurrences: [] };
  }
  const people = await tx
    .select({
      id: members.id,
      role: members.role,
      account: members.accountId,
      quietStart: notificationPreferences.quietStart,
      quietEnd: notificationPreferences.quietEnd,
    })
    .from(members)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(isCurrentMember);
  const cannot = await tx
    .select({ member: unavailabilities.memberId, until: max(unavailabilities.endsAt) })
    .from(unavailabilities)
    .where(
      and(
        lte(unavailabilities.startsAt, asDate(now)),
        gt(unavailabilities.endsAt, asDate(now.subtract({ hours: 24 }))),
      ),
    )
    .groupBy(unavailabilities.memberId);
  // Alone, one from before holds nothing back, as it doesn't in the plan (ADR-0036 §2).
  const only = await onlyMemberOf(tx);
  const untilOf = new Map(
    cannot
      .filter(({ member }) => member !== only)
      .map(({ member, until }) => [member, until && asInstant(until)] as const),
  );
  const having = new Set(rows.map(({ member }) => member));
  const without = people.filter(({ id, account }) => account === null && having.has(id));
  const reachable = people.map(({ id, role, account }) => ({ id, role, hasAccount: !!account }));
  const guardiansOf = await guardiansByChild(
    tx,
    without.map(({ id }) => id),
  );
  return {
    timeZone,
    awayPeriods: await awayPeriodsOf(tx, { only }),
    members: people
      .filter(({ account }) => account !== null)
      .map(({ id, quietStart, quietEnd }) => ({
        id,
        quiet: quietHoursOf({ quietStart, quietEnd }),
        cannotUntil: untilOf.get(id) ?? null,
      })),
    through: without.map(({ id }) => ({
      id,
      to: remindedInstead(reachable, guardiansOf.get(id) ?? new Set()),
      cannotUntil: untilOf.get(id) ?? null,
    })),
    occurrences: rows.map(
      ({ id, assignment, unlistedOn, start, end, status, member, settled, settledFor }) => ({
        id,
        assignment,
        unlistedOn,
        start: asInstant(start),
        end: asInstant(end),
        isOpen: status === 'open',
        // Alone, what nobody has is theirs, as their plan shows it (ADR-0036 §2).
        member: member ?? only ?? null,
        settled,
        settledFor,
      }),
    ),
  };
}

/** The members of the household who guard each of child profiles `children` (ADR-0010 §9). */
async function guardiansByChild(tx: Transaction, children: string[]) {
  const guardians = new Map<string, Set<string>>();
  if (children.length === 0) return guardians;
  const rows = await tx
    .select({ child: profileGuardians.memberId, guardian: members.id })
    .from(profileGuardians)
    .innerJoin(members, eq(members.accountId, profileGuardians.accountId))
    .where(inArray(profileGuardians.memberId, children));
  for (const { child, guardian } of rows) {
    guardians.set(child, (guardians.get(child) ?? new Set()).add(guardian));
  }
  return guardians;
}

/** Keeps with their occurrences that `decided`, some of `reminders`, were decided, and for whom. */
async function settle(
  tx: Transaction,
  { occurrences: read }: HouseholdReminders,
  decided: ReturnType<typeof earlyReminders>,
) {
  for (const { id, settled, settledFor: before } of read) {
    const theirs = decided.filter(({ occurrence }) => occurrence === id);
    if (theirs.length === 0) continue;
    const forAll = theirs.flatMap(({ kind, for: some }) => (some ? [] : [kind]));
    const forSome = theirs.flatMap(({ kind, for: some }) =>
      some ? [[kind, [...(before[kind] ?? []), ...some]] as const] : [],
    );
    const settledFor = Object.fromEntries(
      [...Object.entries(before), ...forSome].filter(([kind]) => !forAll.some((k) => k === kind)),
    );
    await tx
      .update(occurrences)
      .set({ settledReminders: [...settled, ...forAll], settledFor })
      .where(eq(occurrences.id, id));
  }
}

/** What writing the reminders needs: what their pushes do, the queue, and where errors are logged. */
export interface RemindersContext extends PushDeliveryContext {
  queue: JobQueue;
  logger: Logger;
}

/**
 * Writes the notifications of the fixed-task reminders due now, household by household, while
 * reminders are switched on (ADR-0014 §4, §7, clarifications; ADR-0015 §4). One household's error
 * doesn't keep the others' reminders from coming (`eachHousehold`): the next tick tries it again.
 */
export async function queueDueReminders(context: RemindersContext) {
  if (!context.flags.isOn('reminders')) return;
  const failure = { logger: context.logger, event: 'reminders.failed' };
  await eachHousehold(await startedHouseholds(context.db), failure, (household) =>
    remindHousehold(context, household),
  );
}

/**
 * Writes household `household`'s reminders due now. Which were decided is kept with their
 * occurrences in the same transaction, so a tick that runs twice, or on two workers at once, never
 * reminds twice (CODE-19). Each push is queued with its notification instead of by the next pushes'
 * tick, a minute later, when the quiet hours that a reminder comes just before would have begun.
 */
async function remindHousehold(context: RemindersContext, household: string) {
  await inHousehold(context.db, household, async (tx) => {
    const before = context.clock.now();
    if (dueReminders(await remindersOf(tx, before), before).settled.length === 0) return;
    // Decided again under the lock, as plans, members or another worker's tick may have changed
    // them while it waited.
    await planningOf(tx, { lock: true });
    const now = context.clock.now();
    const reminders = await remindersOf(tx, now);
    const due = dueReminders(reminders, now);
    await settle(tx, reminders, due.settled);
    for (const { member, of, occurrences: reminded } of due.notifications) {
      const [notification] = await tx
        .insert(notifications)
        .values({
          householdId: household,
          memberId: member,
          kind: 'reminder.due',
          at: asDate(now),
          reminded,
          // Whose they are, if not the reader's own (§2, clarification).
          subjectId: of ?? null,
          pushAfter: asDate(now),
          // Never e-mailed itself: the morning e-mail lists the day's reminders (§5).
          emailAfter: null,
        })
        .returning({ id: notifications.id });
      if (!notification) throw new Error('No reminder was written.');
      if (context.pushOffered && context.flags.isOn('push-notifications')) {
        await queueJob(context.queue, tx, 'notification-push', {
          household,
          notification: notification.id,
        });
      }
    }
  });
}

/**
 * Settles, inside `tx`, the reminders of assignments `moved` that `earlyReminders` gives, as work
 * changes hands without notice (ADR-0014 §2, clarification). The others come as for any task. One
 * that a morning e-mail listed for whoever gets it now, before they last lost it, is listed again,
 * unless theirs has come today (§5, clarification). Its caller holds the household's planning lock.
 */
export async function settleQuietMoves(
  tx: Transaction,
  now: Temporal.Instant,
  moved: readonly string[],
) {
  if (moved.length === 0) return;
  const reminders = await remindersOf(tx, now);
  // Those whoever got them has now: one moved in next week's plan alone isn't theirs yet.
  const theirs = reminders.occurrences.filter(({ assignment }) => moved.includes(assignment));
  await settle(tx, reminders, earlyReminders({ ...reminders, occurrences: theirs }, now));
  const awaitsToday = await tx
    .select({ id: members.id })
    .from(members)
    .where(or(isNull(members.remindersEmailAfter), lte(members.remindersEmailAfter, asDate(now))));
  for (const { id: member } of awaitsToday) {
    await unlist(
      tx,
      member,
      inArray(
        occurrences.id,
        theirs.map(({ id }) => id),
      ),
    );
  }
}

/**
 * Forgets that a morning e-mail listed the occurrences that `which` says, or any, for member `member`
 * (ADR-0014 §5, clarification).
 */
export const unlist = (tx: Transaction, member: string, which?: SQL) =>
  tx
    .update(occurrences)
    .set({
      listedTo: sql`array_remove(${occurrences.listedTo}, ${member}::uuid)`,
      // Whose it was says nothing once nobody is left who was told.
      listedFor: sql`case when ${occurrences.listedTo} <> array[${member}::uuid] then ${occurrences.listedFor} end`,
    })
    .where(and(arrayContains(occurrences.listedTo, [member]), which));

/**
 * Forgets, of the occurrences that `which` says, or any, whom a morning e-mail listed them for, and
 * for whom their reminders were decided (ADR-0012 §1).
 */
export const forgetTold = (tx: Transaction, which?: SQL) =>
  tx
    .update(occurrences)
    .set({ listedTo: [], listedFor: null, settledFor: {} })
    .where(and(or(ne(occurrences.listedTo, []), ne(occurrences.settledFor, {})), which));

/**
 * Makes the held reminder pushes of member `member`, and those that go to others for them, due at
 * `now`, inside `tx`, as their "I can't today" ends or its end moves (ADR-0014 §4, clarification):
 * each is decided again, so one still held, such as by quiet hours, waits on. One being decided right
 * now is too, once that is done.
 */
export async function releaseReminders(tx: Transaction, member: string, now: Date) {
  await tx
    .update(notifications)
    .set({ pushAfter: now })
    .where(
      and(
        or(eq(notifications.memberId, member), eq(notifications.subjectId, member)),
        eq(notifications.kind, 'reminder.due'),
        isNotNull(notifications.pushAfter),
      ),
    );
}

/**
 * When the pushes of fixed-task reminders still to come go out to the account of notification
 * `job`, from any of its households, for the daily ceiling to leave them room (ADR-0014 §4,
 * clarification): none if it is a reminder itself or has its place already, or if the account
 * doesn't get them by push. Read before the notification is decided, as each household is read in
 * its own transaction.
 */
export async function reminderRoom(
  context: PushDeliveryContext,
  job: { household: string; notification: string },
  now: Temporal.Instant,
): Promise<Temporal.Instant[]> {
  const account = await inHousehold(context.db, job.household, async (tx) => {
    const [row] = await tx
      .select({
        kind: notifications.kind,
        pushCounted: notifications.pushCounted,
        emailCounted: notifications.emailCounted,
        account: members.accountId,
      })
      .from(notifications)
      .innerJoin(members, eq(members.id, notifications.memberId))
      .where(eq(notifications.id, job.notification));
    if (!row?.account || row.kind === 'reminder.due') return null;
    return row.pushCounted || row.emailCounted ? null : row.account;
  });
  return account === null ? [] : remindersToPush(context, account, now);
}

/** The same for `account`, whatever is about to be pushed to it. */
export async function remindersToPush(
  { db, flags, pushOffered }: PushDeliveryContext,
  account: string,
  now: Temporal.Instant,
): Promise<Temporal.Instant[]> {
  if (!pushOffered || !flags.isOn('push-notifications')) return [];
  if (!isReleased('reminder.due', flags)) return [];
  const pushed = await db.transaction(async (tx) => {
    const { channels, emailFallback } = await savedOf(tx, account);
    const { push } = channelsFor('reminder.due', {
      choice: channels.reminders,
      // Only its e-mail depends on that.
      child: false,
      hasPush: (await workingPush(tx, account, now)).length > 0,
      emailFallback,
    });
    return push;
  });
  if (!pushed) return [];
  const times: Temporal.Instant[] = [];
  for (const household of await accountHouseholds(db, account)) {
    await inHousehold(db, household, async (tx) => {
      const [member] = await tx
        .select({ id: members.id })
        .from(members)
        .where(eq(members.accountId, account));
      if (!member) return;
      // Those not yet due first, then those notified: each query sees what was committed as it
      // starts, so one the tick notifies in between counts twice at worst, never not at all.
      const reminders = await remindersOf(tx, now);
      const pending = await tx
        .select({
          at: notifications.at,
          reminded: notifications.reminded,
          subjectId: notifications.subjectId,
        })
        .from(notifications)
        .where(
          and(
            eq(notifications.memberId, member.id),
            isNotNull(notifications.pushAfter),
            eq(notifications.kind, 'reminder.due'),
          ),
        );
      times.push(
        ...reminderPushTimes(
          reminders,
          member.id,
          pending.map(({ at, reminded, subjectId }) => ({
            notifiedAt: asInstant(at),
            of: subjectId,
            occurrences: reminded ?? [],
          })),
          now,
        ),
      );
    });
  }
  return times;
}
