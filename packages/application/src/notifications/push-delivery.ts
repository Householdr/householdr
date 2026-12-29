import {
  accounts,
  accountSuspended,
  households,
  inHousehold,
  members,
  notifications,
  openHouseholds,
  plans,
  pushSubscriptions,
  queueJob,
  sentPushes,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import {
  channelsFor,
  isTooLate,
  choiceFor,
  pushTime,
  reminderPush,
  type QuietHours,
  type ReminderPush,
} from '@householdr/domain';
import { and, eq, inArray, isNotNull, lt, lte } from 'drizzle-orm';
import { eachHousehold } from '../households/each-household';
import type { Clock, Logger, PushOutcome, PushTarget } from '../ports';
import { aboutEach, closedQuestions, type NotificationAbout } from './about';
import { giveBackPlace, takePlace, type Place } from './daily-ceiling';
import { overviewNow } from './daily-overview';
import { savedOf } from './preferences';
import type { PushDeliveryContext } from './push-context';
import { isReleased } from './released';
import { reminderRoom, remindersOf } from './reminders';
import { workingPush } from './working-push';

/** A notification's push, as its job names it. */
interface PushJob {
  household: string;
  notification: string;
}

/** How long a push that failed waits before it is tried again (ADR-0014 §7). */
export const retryAfter = Temporal.Duration.from({ minutes: 5 });
/** How long the times pushes were sent are kept (ADR-0012 §2, clarification). */
const sentKept = Temporal.Duration.from({ hours: 48 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Queues a job for each notification whose push is due, household by household, while push is
 * offered and switched on (ADR-0014 §7, ADR-0015 §4). Each is keyed by its notification, so a tick
 * that runs twice queues it once (CODE-19). It visits every household not closed: one still in
 * setup has no plans, but its last head may leave naming the next (ADR-0010 §3). One household's
 * error doesn't keep the others' pushes from being queued (`eachHousehold`).
 */
export async function queueDuePushes(
  context: PushDeliveryContext & { queue: JobQueue; logger: Logger },
) {
  if (!context.pushOffered || !context.flags.isOn('push-notifications')) return;
  const now = asDate(context.clock.now());
  const failure = { logger: context.logger, event: 'pushes.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, (household) =>
    inHousehold(context.db, household, async (tx) => {
      const due = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(isNotNull(notifications.pushAfter), lte(notifications.pushAfter, now)));
      for (const { id } of due) {
        await queueJob(context.queue, tx, 'notification-push', { household, notification: id });
      }
    }),
  );
}

/** A push to send now: to whom, where, and what it says, for the worker to write. */
export interface PreparedPush {
  account: string;
  /** Its place in the account's daily ceiling (ADR-0014 §4). */
  place: Place;
  /** The account's culture, such as `nl-BE`, to write it in (ADR-0014 §6). */
  culture: string;
  targets: PushTarget[];
  household: string;
  /** What it is about, for its sentence. */
  about: NotificationAbout;
}

/** Never again: the notification stays in the list, with no push to come (ADR-0014 §4). */
const noPush = (tx: Transaction, id: string) =>
  tx.update(notifications).set({ pushAfter: null }).where(eq(notifications.id, id));

/** When a push that isn't a reminder's goes: at once, after quiet hours, or never, a day on (§4). */
function pushOf(
  notifiedAt: Temporal.Instant,
  quiet: QuietHours,
  timeZone: string,
  now: Temporal.Instant,
): { kind: 'send'; occurrences: null } | Exclude<ReminderPush, { kind: 'send' }> {
  if (isTooLate(notifiedAt, now)) return { kind: 'drop' };
  const until = pushTime(now, quiet, timeZone);
  return Temporal.Instant.compare(until, now) > 0
    ? { kind: 'wait', until }
    : { kind: 'send', occurrences: null };
}

/**
 * Decides a notification's push, now that it is due (ADR-0014 §3–§5, §7, clarifications), and
 * returns it to send, or null. None while push isn't offered or is switched off (ADR-0015 §4), or
 * the notification's kind isn't released (CODE-20), for a kind the catalogue keeps in the app, for
 * a member who has no account any more, chose no push or has no device with it on, a day after the
 * notification, for a question answered since, or over the daily ceiling, with room left for the
 * day's reminders: the notification stays in the list. One in quiet hours waits until they end, in
 * the household's time zone. A reminder is checked again (`reminderPush`): it names only what is
 * still to do, also waits while its member can't, and may still go out just into quiet hours if it
 * was due before them. A daily overview counts only what is still to do, and doesn't go with
 * nothing left, once the day is over, or while its member can't (`overviewNow`). A push to send is
 * taken off the notification first, so a job that runs again never sends it twice (ADR-0014 §7).
 */
export async function preparePush(
  context: PushDeliveryContext,
  job: PushJob,
): Promise<PreparedPush | null> {
  const now = context.clock.now();
  const room = await reminderRoom(context, job, now);
  return inHousehold(context.db, job.household, async (tx) => {
    const [row] = await tx
      .select({
        at: notifications.at,
        kind: notifications.kind,
        role: members.role,
        account: members.accountId,
        culture: accounts.culture,
        suspended: accountSuspended(accounts.id),
        household: households.name,
        timeZone: households.timeZone,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        swapId: notifications.swapId,
        changed: notifications.changed,
        reminded: notifications.reminded,
        later: notifications.later,
        subjectId: notifications.subjectId,
        memberId: notifications.memberId,
        pushCounted: notifications.pushCounted,
        emailCounted: notifications.emailCounted,
      })
      .from(notifications)
      .innerJoin(members, eq(members.id, notifications.memberId))
      .leftJoin(accounts, eq(accounts.id, members.accountId))
      .innerJoin(households, eq(households.id, notifications.householdId))
      // One about a plan goes with it (`notifications_plan`); one about being named head has none.
      .leftJoin(
        plans,
        and(
          eq(plans.householdId, notifications.householdId),
          eq(plans.weekStart, notifications.week),
        ),
      )
      .where(and(eq(notifications.id, job.notification), lte(notifications.pushAfter, asDate(now))))
      .for('update', { of: notifications });
    if (!row) return null;
    // Whom it is for left or lost their account while it was held: nobody to send it to. Nor is
    // anything sent to a suspended account (§2, clarification).
    if (row.account === null || row.culture === null || row.suspended) {
      await noPush(tx, job.notification);
      return null;
    }
    const notifiedAt = Temporal.Instant.fromEpochMilliseconds(row.at.getTime());
    if (
      !context.pushOffered ||
      !context.flags.isOn('push-notifications') ||
      !isReleased(row.kind, context.flags)
    ) {
      await noPush(tx, job.notification);
      return null;
    }
    const preferences = await savedOf(tx, row.account);
    const targets = await workingPush(tx, row.account, now);
    const { push } = channelsFor(row.kind, {
      choice: choiceFor(row.kind, preferences.channels),
      child: row.role === 'child',
      hasPush: targets.length > 0,
      emailFallback: preferences.emailFallback,
    });
    const asked = { ...row, id: job.notification };
    const decided =
      row.kind === 'reminder.due'
        ? reminderPush(
            {
              notifiedAt,
              of: row.subjectId,
              occurrences: row.reminded ?? [],
            },
            row.memberId,
            await remindersOf(tx, now),
            now,
          )
        : pushOf(notifiedAt, preferences.quietHours, row.timeZone, now);
    // An overview counts what is still to do.
    const counted =
      push && row.kind === 'daily.overview' && decided.kind === 'send'
        ? await overviewNow(tx, { member: row.memberId, notifiedAt, timeZone: row.timeZone }, now)
        : undefined;
    if (counted === null) {
      await noPush(tx, job.notification);
      return null;
    }
    if (!push || decided.kind === 'drop' || (await closedQuestions(tx, [asked], now)).size > 0) {
      await noPush(tx, job.notification);
      return null;
    }
    if (decided.kind === 'wait') {
      await tx
        .update(notifications)
        .set({ pushAfter: asDate(decided.until) })
        .where(eq(notifications.id, job.notification));
      return null;
    }
    await noPush(tx, job.notification);
    const place = await takePlace(tx, 'push', { ...asked, account: row.account }, now, room);
    if (!place) return null;
    const [described] = await aboutEach(
      tx,
      [
        counted
          ? {
              ...row,
              reminded: counted.today,
              later: counted.later && { ...counted.later, by: counted.later.by.toString() },
            }
          : { ...row, reminded: decided.occurrences },
      ],
      now,
    );
    if (!described) throw new Error('A notification without what it is about.');
    return {
      account: row.account,
      place,
      culture: row.culture,
      targets,
      household: row.household,
      about: described.about,
    };
  });
}

/**
 * Records what came of a notification's push (ADR-0014 §4, §7, clarifications): the subscriptions
 * the push service no longer knows, deleted; and, if no device took it, its place in the daily
 * ceiling given back, and, while the notification still exists, the push due again in 5 minutes if
 * some device may take it later. One that no device can take any more may need its e-mail the same
 * day (§5).
 */
export async function pushSent(
  context: PushDeliveryContext,
  job: PushJob & {
    account: string;
    place: Place;
    outcomes: { endpoint: string; outcome: PushOutcome }[];
  },
) {
  const now = context.clock.now();
  const of = (outcome: PushOutcome) =>
    job.outcomes.filter((o) => o.outcome === outcome).map((o) => o.endpoint);
  await forgetGone(context.db, job.account, job.outcomes);
  if (of('sent').length > 0) return;
  await inHousehold(context.db, job.household, async (tx) => {
    const id = job.notification;
    await giveBackPlace(tx, 'push', { id, account: job.account, place: job.place });
    if (of('failed').length > 0) {
      await tx
        .update(notifications)
        .set({ pushAfter: asDate(now.add(retryAfter)) })
        .where(eq(notifications.id, id));
    } else {
      // The e-mail fallback is decided again: at once if it needs the same day, or with the next
      // morning e-mail, if it is still to go in one (§5).
      await tx
        .update(notifications)
        .set({ sameDayAfter: asDate(now) })
        .where(and(eq(notifications.id, id), isNotNull(notifications.emailAfter)));
    }
  });
}

/** Deletes the account's subscriptions that the push service no longer knows (ADR-0014 §7). */
export async function forgetGone(
  db: Database,
  account: string,
  outcomes: readonly { endpoint: string; outcome: PushOutcome }[],
) {
  const gone = outcomes.filter((one) => one.outcome === 'gone').map((one) => one.endpoint);
  if (gone.length === 0) return;
  await db
    .delete(pushSubscriptions)
    .where(
      and(eq(pushSubscriptions.accountId, account), inArray(pushSubscriptions.endpoint, gone)),
    );
}

/**
 * Forgets when pushes and same-day e-mails took their place in the daily ceiling, two days on
 * (ADR-0012 §2, clarifications). Runs twice harmlessly.
 */
export async function deleteExpiredPushes(context: { db: Database; clock: Clock }) {
  const before = asDate(context.clock.now().subtract(sentKept));
  await context.db.delete(sentPushes).where(lt(sentPushes.sentAt, before));
}
