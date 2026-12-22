import {
  accounts,
  assignments,
  awayPeriods,
  households,
  inHousehold,
  members,
  notifications,
  occurrences,
  openHouseholds,
  plans,
  queueJob,
  swaps,
  tasks,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import {
  categoryOf,
  channelsFor,
  emailTime,
  householdDate,
  isChosen,
  isTooLate,
  readyAt,
  sameDayTasks,
  type NotificationKind,
} from '@householdr/domain';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, type SQL } from 'drizzle-orm';
import { aboutEach, closedQuestions, type NotificationAbout } from './about';
import type { MorningEmailContext } from './morning-email';
import { savedOf } from './preferences';
import { countSent, mayStillSend, workingPush } from './push-delivery';
import { isReleased } from './released';
import { newUnsubscribeToken } from './unsubscribe';

/** A notification's same-day e-mail, as its job names it. */
interface SameDayEmailJob {
  household: string;
  notification: string;
}

/** How long a same-day e-mail that failed waits before it is tried again (ADR-0014 §7). */
const retryAfter = Temporal.Duration.from({ minutes: 5 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/**
 * Whether same-day e-mails are released (CODE-20): with the plan changes they are for, a plan
 * published included, and while the e-mails of notifications are on at all.
 */
const areReleased = ({ flags }: MorningEmailContext) =>
  flags.isOn('morning-email') && flags.isOn('plan-change-notifications');

/**
 * Queues a job for each notification that may need the same day, household by household, once it is
 * ready, while same-day e-mails are released (ADR-0014 §5, clarification). Each is keyed by its
 * notification, so a tick that runs twice queues it once (CODE-19).
 */
export async function queueDueSameDayEmails(context: MorningEmailContext & { queue: JobQueue }) {
  if (!areReleased(context)) return;
  const now = asDate(context.clock.now());
  for (const household of await openHouseholds(context.db)) {
    await inHousehold(context.db, household, async (tx) => {
      const due = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(isNotNull(notifications.sameDayAfter), lte(notifications.sameDayAfter, now)));
      for (const { id } of due) {
        await queueJob(context.queue, tx, 'same-day-email', { household, notification: id });
      }
    });
  }
}

/** A same-day e-mail to send now: to whom, and what it says, for the worker to write. */
export interface PreparedSameDayEmail {
  account: string;
  /** The address the account signs in with (ADR-0014 §5, clarification). */
  to: string;
  /** The account's culture, such as `nl-BE`, to write it in (ADR-0014 §6). */
  culture: string;
  household: string;
  /** The household's, which its times are read in (ADR-0014 §6). */
  timeZone: string;
  /** What the notification is about, for its sentence. */
  about: NotificationAbout;
  /** The fixed tasks it needs the same day for, each with its window, soonest first. */
  tasks: { name: string; start: Temporal.Instant; end: Temporal.Instant }[];
  /** Its unsubscribe link's token, made for this e-mail (ADR-0014 §6, clarification). */
  unsubscribe: string;
}

/** A notification, as far as it says which tasks it is about. */
interface Subject {
  kind: NotificationKind;
  memberId: string;
  weekStart: string | null;
  swapId: string | null;
  changed: string[] | null;
}

/** The assignments of a swap: those in it, or only what its proposer is given in return. */
async function inSwap(tx: Transaction, id: string, which: 'both' | 'taken'): Promise<string[]> {
  const [swap] = await tx
    .select({ give: swaps.give, take: swaps.take })
    .from(swaps)
    .where(eq(swaps.id, id));
  if (!swap) return [];
  return [...(which === 'both' ? [swap.give] : []), ...(swap.take === null ? [] : [swap.take])];
}

/**
 * The open tasks a notification is about: both in a swap proposed; or, for a plan change, those it
 * gives the member that are still theirs. In a plan published, not one that moved to them since,
 * which that notification isn't about, and which would show a leave (ADR-0014 §2, clarification,
 * ADR-0018 §8).
 */
async function tasksOf(tx: Transaction, { kind, memberId, weekStart, swapId, changed }: Subject) {
  const theirs = eq(assignments.memberId, memberId);
  const which = async (): Promise<SQL | undefined> => {
    switch (kind) {
      case 'swap.proposed':
        return inArray(assignments.id, swapId ? await inSwap(tx, swapId, 'both') : []);
      case 'swap.accepted':
        return and(
          theirs,
          inArray(assignments.id, swapId ? await inSwap(tx, swapId, 'taken') : []),
        );
      case 'plan.changed':
        return and(theirs, inArray(assignments.id, changed ?? []));
      case 'plan.published':
        return and(
          theirs,
          eq(plans.weekStart, weekStart ?? ''),
          ne(assignments.reason, 're-allocated: member unavailable'),
        );
      default:
        return undefined;
    }
  };
  const condition = await which();
  if (!condition) return [];
  const rows = await tx
    .select({
      name: tasks.name,
      timing: tasks.timing,
      closes: assignments.windowEnd,
      // Its own window, not the part in this plan: one carried over from an earlier week is no
      // longer at set times, as its own is over (ADR-0002 §2).
      start: occurrences.windowStart,
      end: occurrences.windowEnd,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(and(condition, eq(occurrences.status, 'open')))
    .orderBy(asc(occurrences.windowStart), asc(tasks.name));
  return rows.map(({ name, timing, closes, start, end }) => ({
    name,
    closes: asInstant(closes),
    setTimes: timing === 'fixed' ? { start: asInstant(start), end: asInstant(end) } : null,
  }));
}

/** Whether the household is away on `day`, when no reminder comes (ADR-0005 §5). */
async function isAwayOn(tx: Transaction, day: Temporal.PlainDate) {
  const text = day.toString();
  const [period] = await tx
    .select({ id: awayPeriods.id })
    .from(awayPeriods)
    .where(and(lte(awayPeriods.firstDay, text), gte(awayPeriods.lastDay, text)))
    .limit(1);
  return period !== undefined;
}

/**
 * Decides whether a notification needs the same day, now that it is ready (ADR-0014 §5,
 * clarification), and returns its e-mail to send, or null: then it waits for the next morning
 * e-mail, which leaves out what the member doesn't get by e-mail. It needs it for a swap proposed
 * with a task that closes by then, or a plan change that gives a fixed task whose first reminder is
 * due before then, unless the household is away, when no reminder comes (ADR-0005 §5). None
 * for a member who doesn't get it by e-mail, for an offer that has closed since, over the daily
 * ceiling, or while it isn't released (CODE-20). Quiet hours don't hold it: e-mail wakes nobody
 * (§4). It is decided once, and one to send is taken off the morning e-mail first, so neither a job
 * that runs again nor the morning e-mail sends it twice (§7).
 */
export async function prepareSameDayEmail(
  context: MorningEmailContext,
  job: SameDayEmailJob,
): Promise<PreparedSameDayEmail | null> {
  const now = context.clock.now();
  return inHousehold(context.db, job.household, async (tx) => {
    const [row] = await tx
      .select({
        id: notifications.id,
        at: notifications.at,
        kind: notifications.kind,
        role: members.role,
        account: members.accountId,
        to: accounts.email,
        culture: accounts.culture,
        household: households.name,
        timeZone: households.timeZone,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        swapId: notifications.swapId,
        changed: notifications.changed,
        subjectId: notifications.subjectId,
        memberId: notifications.memberId,
        emailAfter: notifications.emailAfter,
        counted: notifications.counted,
      })
      .from(notifications)
      .innerJoin(members, eq(members.id, notifications.memberId))
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .innerJoin(households, eq(households.id, notifications.householdId))
      .leftJoin(
        plans,
        and(
          eq(plans.householdId, notifications.householdId),
          eq(plans.weekStart, notifications.week),
        ),
      )
      .where(
        and(eq(notifications.id, job.notification), lte(notifications.sameDayAfter, asDate(now))),
      )
      .for('update', { of: notifications });
    if (!row?.account) return null;
    const { account, kind, timeZone } = row;
    await tx.update(notifications).set({ sameDayAfter: null }).where(eq(notifications.id, row.id));
    // Already e-mailed, or not to be.
    if (row.emailAfter === null) return null;
    if (!areReleased(context) || !isReleased(kind, context.flags) || !isChosen(kind)) return null;
    const preferences = await savedOf(tx, account);
    const hasPush =
      context.pushOffered &&
      context.flags.isOn('push-notifications') &&
      (await workingPush(tx, account, now)).length > 0;
    const { email } = channelsFor(kind, {
      choice: preferences.channels[categoryOf(kind)],
      child: row.role === 'child',
      hasPush,
      emailFallback: preferences.emailFallback,
    });
    const ready = readyAt(kind, asInstant(row.at));
    if (!email || isTooLate(ready, now) || (await closedQuestions(tx, [row])).size > 0) return null;
    const morning = emailTime(ready, preferences.quietHours, timeZone);
    // That e-mail is due by now, as after a worker outage: it takes the notification.
    if (Temporal.Instant.compare(morning, now) <= 0) return null;
    const urgent = sameDayTasks(kind, await tasksOf(tx, row), {
      now,
      morning,
      quiet: preferences.quietHours,
      timeZone,
    });
    if (urgent.length === 0) return null;
    if (kind !== 'swap.proposed' && (await isAwayOn(tx, householdDate(now, timeZone)))) return null;
    if (!(await mayStillSend(tx, { account, timeZone, counted: row.counted }, now))) return null;
    await tx.update(notifications).set({ emailAfter: null }).where(eq(notifications.id, row.id));
    const [described] = await aboutEach(tx, [row]);
    if (!described) throw new Error('A notification without what it is about.');
    return {
      account,
      to: row.to,
      culture: row.culture,
      household: row.household,
      timeZone,
      about: described.about,
      tasks: urgent.flatMap(({ name, setTimes }) => (setTimes ? [{ name, ...setTimes }] : [])),
      unsubscribe: await newUnsubscribeToken(tx, account, now),
    };
  });
}

/** Records that a same-day e-mail was sent, for the daily ceiling (ADR-0014 §5, clarification). */
export async function sameDayEmailSent(
  context: MorningEmailContext,
  job: SameDayEmailJob & { account: string },
) {
  await countSent(context, job);
}

/**
 * Gives a same-day e-mail that couldn't be sent back to its notification (ADR-0014 §5, §7): it is
 * decided again in 5 minutes, or goes in the next morning e-mail if that comes first.
 */
export async function sameDayEmailFailed(context: MorningEmailContext, job: SameDayEmailJob) {
  const now = context.clock.now();
  await inHousehold(context.db, job.household, (tx) =>
    tx
      .update(notifications)
      .set({ emailAfter: asDate(now), sameDayAfter: asDate(now.add(retryAfter)) })
      .where(and(eq(notifications.id, job.notification), isNull(notifications.emailAfter))),
  );
}
