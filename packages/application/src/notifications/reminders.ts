import {
  assignments,
  awayPeriods,
  households,
  inHousehold,
  members,
  notifications,
  occurrences,
  plans,
  queueJob,
  startedHouseholds,
  tasks,
  unavailabilities,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { dueReminders, type HouseholdReminders, type RemindedMember } from '@householdr/domain';
import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { savedOf } from './preferences';
import type { PushDeliveryContext } from './push-context';

/**
 * How far ahead windows are read: today's last reminder is up to 25 hours off, and quiet hours put
 * one up to a day before its window opens (ADR-0014 §4, clarification).
 */
const ahead = Temporal.Duration.from({ hours: 72 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/**
 * What the household's reminders depend on at `now` (ADR-0014 §4, clarifications): the fixed
 * tasks' occurrences in its published plans whose window hasn't closed, each with whoever has it
 * now; and, of those, the members with an account, with their quiet hours and the "I can't today"
 * they are in, if any (ADR-0005 §3).
 */
export async function remindersOf(
  tx: Transaction,
  now: Temporal.Instant,
): Promise<HouseholdReminders> {
  const [household] = await tx.select({ timeZone: households.timeZone }).from(households);
  if (!household) throw new Error('The household is gone.');
  const { timeZone } = household;
  const rows = await tx
    // Once, in its own week's plan, the first that has it, though a later plan may carry it too.
    .selectDistinctOn([occurrences.id], {
      id: occurrences.id,
      start: occurrences.windowStart,
      end: occurrences.windowEnd,
      status: occurrences.status,
      settled: occurrences.settledReminders,
      member: assignments.memberId,
      account: members.accountId,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .leftJoin(members, eq(members.id, assignments.memberId))
    .where(
      and(
        eq(plans.status, 'published'),
        eq(tasks.timing, 'fixed'),
        gt(occurrences.windowEnd, asDate(now)),
        lte(occurrences.windowStart, asDate(now.add(ahead))),
      ),
    )
    .orderBy(asc(occurrences.id), asc(plans.weekStart));
  const accounts = new Map(
    rows.flatMap(({ member, account }) => (member && account ? [[member, account] as const] : [])),
  );
  if (rows.length === 0) {
    return { timeZone, awayPeriods: [], members: [], occurrences: [] };
  }
  const cannot = await tx
    .select({ member: unavailabilities.memberId, until: unavailabilities.endsAt })
    .from(unavailabilities)
    .where(
      and(lte(unavailabilities.startsAt, asDate(now)), gt(unavailabilities.endsAt, asDate(now))),
    );
  const untilOf = new Map(cannot.map(({ member, until }) => [member, asInstant(until)]));
  const reminded: RemindedMember[] = [];
  for (const [id, account] of accounts) {
    const { quietHours: quiet } = await savedOf(tx, account);
    reminded.push({ id, quiet, cannotUntil: untilOf.get(id) ?? null });
  }
  const away = await tx
    .select({ from: awayPeriods.firstDay, to: awayPeriods.lastDay })
    .from(awayPeriods);
  return {
    timeZone,
    awayPeriods: away.map(({ from, to }) => ({
      from: Temporal.PlainDate.from(from),
      to: Temporal.PlainDate.from(to),
    })),
    members: reminded,
    occurrences: rows.map(({ id, start, end, status, member, settled }) => ({
      id,
      start: asInstant(start),
      end: asInstant(end),
      isOpen: status === 'open',
      member,
      settled,
    })),
  };
}

/**
 * Writes the notifications of the fixed-task reminders due now, household by household, while
 * reminders are released (ADR-0014 §4, §7, clarifications, CODE-20). Which reminders were decided
 * is kept with their occurrences in the same transaction, so a tick that runs twice, or on two
 * workers at once, never reminds twice (CODE-19). Each push is queued with its notification
 * instead of by the next pushes' tick, a minute later, when the quiet hours that a reminder
 * comes just before would have begun.
 */
export async function queueDueReminders(context: PushDeliveryContext & { queue: JobQueue }) {
  if (!context.flags.isOn('reminders')) return;
  const now = context.clock.now();
  for (const household of await startedHouseholds(context.db)) {
    await inHousehold(context.db, household, async (tx) => {
      const reminders = await remindersOf(tx, now);
      const due = dueReminders(reminders, now);
      if (due.settled.length === 0) return;
      // Before any occurrence, in the order drafting locks them, as the notifications refer to it.
      await tx.select({ id: households.id }).from(households).for('key share');
      const mine = new Set<string>();
      for (const { id, settled } of reminders.occurrences.toSorted((a, b) =>
        a.id.localeCompare(b.id),
      )) {
        const kinds = due.settled.filter(({ occurrence }) => occurrence === id);
        if (kinds.length === 0) continue;
        // Only from what was read: a worker that settled one meanwhile reminds of it.
        const taken = await tx
          .update(occurrences)
          .set({ settledReminders: [...settled, ...kinds.map(({ kind }) => kind)] })
          .where(and(eq(occurrences.id, id), eq(occurrences.settledReminders, [...settled])))
          .returning({ id: occurrences.id });
        if (taken.length > 0) mine.add(id);
      }
      for (const { member, occurrences: named } of due.notifications) {
        const reminded = named.filter((id) => mine.has(id));
        if (reminded.length === 0) continue;
        const [notification] = await tx
          .insert(notifications)
          .values({
            householdId: household,
            memberId: member,
            kind: 'reminder.due',
            at: asDate(now),
            reminded,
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
}

/**
 * Makes the held reminder pushes of member `member` due at `now`, inside `tx`, as their "I can't
 * today" ends or its end moves (ADR-0014 §4, clarification): each is decided again, so one still
 * held, such as by quiet hours, waits on.
 */
export async function releaseReminders(tx: Transaction, member: string, now: Date) {
  await tx
    .update(notifications)
    .set({ pushAfter: now })
    .where(
      and(
        eq(notifications.memberId, member),
        eq(notifications.kind, 'reminder.due'),
        gt(notifications.pushAfter, now),
      ),
    );
}
