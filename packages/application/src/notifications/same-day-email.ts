import {
  accounts,
  accountSuspended,
  assignments,
  households,
  inHousehold,
  members,
  notifications,
  ownAddress,
  occurrences,
  openHouseholds,
  plans,
  queueJob,
  swaps,
  tasks,
  unavailabilities,
  type JobQueue,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import {
  channelsFor,
  choiceFor,
  emailTime,
  householdDate,
  isTooLate,
  readyAt,
  sameDayTasks,
  type NotificationKind,
  type Window,
} from '@householdr/domain';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { aboutEach, closedQuestions, type NotificationAbout, type TaskWindow } from './about';
import { eachHousehold } from '../households/each-household';
import { onlyMemberOf } from '../households/household-of-one';
import { ownDaysIn } from '../plans/own-days';
import { awayPeriodsOf } from '../plans/planning';
import type { Logger } from '../ports';
import { taskNameOf } from '../tasks/task-name';
import { giveBackPlace, takePlace, type Place } from './daily-ceiling';
import type { MorningEmailContext } from './morning-email';
import { savedOf } from './preferences';
import { isReleased } from './released';
import { newUnsubscribeToken } from './unsubscribe';
import { giveBackSummaries, takeSummaries, type WeekSummary } from './week-summary';
import { workingPush } from './working-push';

/** A notification's same-day e-mail, as its job names it. */
interface SameDayEmailJob {
  household: string;
  notification: string;
}

/** How long a same-day e-mail that failed waits before it is tried again (ADR-0014 §7). */
const retryAfter = Temporal.Duration.from({ minutes: 5 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/** Whether same-day e-mails go: while the morning e-mail, whose switch is theirs too, is on (ADR-0015 §4). */
const areOn = ({ flags }: MorningEmailContext) => flags.isOn('morning-email');

/**
 * Queues a job for each notification that may need the same day, household by household, once it is
 * ready, while same-day e-mails go (`areOn`; ADR-0014 §5, clarification). Each is keyed by its
 * notification, so a tick that runs twice queues it once (CODE-19). One household's error doesn't
 * keep the others' e-mails from being queued (`eachHousehold`).
 */
export async function queueDueSameDayEmails(
  context: MorningEmailContext & { queue: JobQueue; logger: Logger },
) {
  if (!areOn(context)) return;
  const now = asDate(context.clock.now());
  const failure = { logger: context.logger, event: 'same-day-emails.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, (household) =>
    inHousehold(context.db, household, async (tx) => {
      const due = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(isNotNull(notifications.sameDayAfter), lte(notifications.sameDayAfter, now)));
      for (const { id } of due) {
        await queueJob(context.queue, tx, 'same-day-email', { household, notification: id });
      }
    }),
  );
}

/** A same-day e-mail to send now: to whom, and what it says, for the worker to write. */
export interface PreparedSameDayEmail {
  account: string;
  /** Its place in the account's daily ceiling (ADR-0014 §5, clarification). */
  place: Place;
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
  tasks: TaskWindow[];
  /** Of a plan just published, what they have to do in it, if they chose the summary (§2). */
  summaries: WeekSummary[];
  /** Its unsubscribe link's token, made for this e-mail (ADR-0014 §6, clarification). */
  unsubscribe: string;
}

/** A notification, as far as it says which tasks it may need the same day for. */
interface Subject {
  kind: NotificationKind;
  memberId: string;
  swapId: string | null;
  given: Record<string, number> | null;
}

/** The assignments of swap `id`: the one offered, and the one asked in return, if any. */
async function inSwap(tx: Transaction, id: string | null): Promise<string[]> {
  if (id === null) return [];
  const [swap] = await tx
    .select({ give: swaps.give, take: swaps.take })
    .from(swaps)
    .where(eq(swaps.id, id));
  return swap ? [swap.give, ...(swap.take === null ? [] : [swap.take])] : [];
}

/**
 * The open tasks a notification may need the same day for: those in a swap proposed; or, for a plan
 * change, those that very change gave the member, as long as nothing moved them since and no
 * morning e-mail listed them for the member as theirs already (§2, §5, clarifications). One that was
 * taken off them and came back, as by a leave, isn't among them, however late this is decided
 * (ADR-0014 §2, clarification, ADR-0018 §8). One offered on the last of its own days `daysOf` counts
 * as closing with them, as an answer the next morning would be too late (ADR-0038, consequences).
 */
async function tasksOf(
  tx: Transaction,
  { kind, memberId, swapId, given }: Subject,
  now: Temporal.Instant,
  daysOf: Awaited<ReturnType<typeof ownDaysIn>>,
) {
  const offered = kind === 'swap.proposed';
  const gave = given ?? {};
  const ids = offered ? await inSwap(tx, swapId) : Object.keys(gave);
  if (ids.length === 0) return [];
  // Once its days are over, it can still be done until its window closes (ADR-0038 §3).
  const closing = (days: Window | undefined) => {
    const end = days?.end.toInstant();
    return end && Temporal.Instant.compare(end, now) > 0 ? end : undefined;
  };
  const rows = await tx
    .select({
      id: assignments.id,
      task: occurrences.taskId,
      date: scheduleDate,
      member: assignments.memberId,
      version: assignments.version,
      name: tasks.name,
      template: tasks.template,
      timing: tasks.timing,
      closes: assignments.windowEnd,
      start: occurrences.windowStart,
      end: occurrences.windowEnd,
      listedTo: occurrences.listedTo,
      listedFor: occurrences.listedFor,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(and(inArray(assignments.id, ids), eq(occurrences.status, 'open')))
    .orderBy(asc(occurrences.windowStart), asc(tasks.name), asc(tasks.template));
  return rows
    .filter(
      ({ id, member, version, listedTo, listedFor }) =>
        offered ||
        (member === memberId &&
          version === gave[id] &&
          !(listedFor === memberId && listedTo.includes(memberId))),
    )
    .map(({ task, date, name, template, timing, closes, start, end }) => ({
      name: taskNameOf({ name, template }),
      closes: closing(daysOf({ task, date: Temporal.PlainDate.from(date) })) ?? asInstant(closes),
      // One carried over closes with its new week, after its own window did (ADR-0002 §2).
      setTimes:
        timing === 'fixed' && closes <= end
          ? { start: asInstant(start), end: asInstant(end) }
          : null,
    }));
}

/** Whether member `memberId` can't at `now` ("I can't today", ADR-0005 §3). */
async function cannot(tx: Transaction, memberId: string, now: Temporal.Instant) {
  const rows = await tx
    .select({ id: unavailabilities.id })
    .from(unavailabilities)
    .where(
      and(
        eq(unavailabilities.memberId, memberId),
        lte(unavailabilities.startsAt, asDate(now)),
        gt(unavailabilities.endsAt, asDate(now)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Decides whether a notification needs the same day, now that it is ready (ADR-0014 §5,
 * clarification), and returns its e-mail to send, or null: then it waits for the next morning
 * e-mail, which leaves out what the member doesn't get by e-mail. It needs it for a swap proposed
 * with a task that closes by then, or a plan change that gives a fixed task whose first reminder is
 * due before then, unless the household is away as that comes (ADR-0005 §5). None for a member who
 * doesn't get it by e-mail or can't now ("I can't today", ADR-0005 §3), for an offer that has closed
 * since, over the daily ceiling, or while they don't go (`areOn`). It leaves no room for the day's reminders, as it can't wait (§5,
 * clarification). Quiet hours don't hold it: e-mail wakes nobody (§4). It is decided once, and one
 * to send is taken off the morning e-mail first, so neither a job that runs again nor the morning
 * e-mail sends it twice (§7).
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
        household: households.name,
        timeZone: households.timeZone,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        swapId: notifications.swapId,
        changed: notifications.changed,
        reminded: notifications.reminded,
        subjectId: notifications.subjectId,
        memberId: notifications.memberId,
        emailAfter: notifications.emailAfter,
        given: notifications.given,
        pushCounted: notifications.pushCounted,
        emailCounted: notifications.emailCounted,
      })
      .from(notifications)
      .innerJoin(members, eq(members.id, notifications.memberId))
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
    // Held from before its address is read until the e-mail's unsubscribe link is made, so that the
    // link is always for the address the e-mail goes to (ADR-0028 §1). After the notification, the
    // order `takePlace` takes them in. A morning e-mail takes them the other way round, but holds
    // the account no more strongly than this, so neither this nor `takePlace` waits for it.
    const [recipient] = await tx
      .select({
        to: ownAddress,
        culture: accounts.culture,
        suspended: accountSuspended(accounts.id),
      })
      .from(accounts)
      .where(eq(accounts.id, account))
      .for('key share');
    if (!recipient) return null;
    await tx.update(notifications).set({ sameDayAfter: null }).where(eq(notifications.id, row.id));
    // Already e-mailed, or not to be.
    if (row.emailAfter === null) return null;
    // Nothing is sent to a suspended account (§2, clarification), nor to a managed one, which has no
    // address of its own (§3, clarification).
    const { suspended, to, culture } = recipient;
    if (suspended || to === null) return null;
    if (!areOn(context) || !isReleased(kind, context.flags)) return null;
    const preferences = await savedOf(tx, account);
    const hasPush =
      context.pushOffered &&
      context.flags.isOn('push-notifications') &&
      (await workingPush(tx, account, now)).length > 0;
    const { email } = channelsFor(kind, {
      choice: choiceFor(kind, preferences.channels),
      child: row.role === 'child',
      hasPush,
      emailFallback: preferences.emailFallback,
    });
    const ready = readyAt(kind, asInstant(row.at));
    if (!email || isTooLate(ready, now) || (await closedQuestions(tx, [row], now)).size > 0)
      return null;
    const morning = emailTime(ready, preferences.quietHours, timeZone);
    // That e-mail is due by now, as after a worker outage: it takes the notification.
    if (Temporal.Instant.compare(morning, now) <= 0) return null;
    // Alone, one from before holds nothing back, as it doesn't in the plan (ADR-0036 §2).
    const only = await onlyMemberOf(tx, context.flags);
    if (row.memberId !== only && (await cannot(tx, row.memberId, now))) return null;
    const week = row.weekStart !== null &&
      row.weekEnd !== null && {
        start: Temporal.PlainDate.from(row.weekStart),
        end: Temporal.PlainDate.from(row.weekEnd),
      };
    const daysOf = week ? await ownDaysIn(tx, week, timeZone) : () => undefined;
    const urgent = sameDayTasks(kind, await tasksOf(tx, row, now, daysOf), {
      now,
      morning,
      quiet: preferences.quietHours,
      timeZone,
      away: await awayPeriodsOf(tx, {
        from: householdDate(now, timeZone),
        before: householdDate(morning, timeZone).add({ days: 1 }),
        only,
      }),
    });
    if (urgent.length === 0) return null;
    const place = await takePlace(tx, 'email', { ...row, account }, now);
    if (!place) return null;
    await tx.update(notifications).set({ emailAfter: null }).where(eq(notifications.id, row.id));
    // The next morning e-mail then has none of this plan's (§2, clarification).
    const summaries =
      kind === 'plan.published'
        ? await takeSummaries(
            tx,
            context,
            {
              member: row.memberId,
              role: row.role,
              since: preferences.weekSummarySince,
              quiet: preferences.quietHours,
              timeZone,
              week: row.weekStart,
            },
            now,
          )
        : [];
    // Nor does it say that the plan of one of these is published, or an e-mail of that plan's own.
    if (summaries.length > 0) {
      await tx
        .update(notifications)
        .set({ emailAfter: null, sameDayAfter: null })
        .where(
          and(
            eq(notifications.memberId, row.memberId),
            eq(notifications.kind, 'plan.published'),
            inArray(
              notifications.week,
              summaries.map(({ week }) => week.first.toString()),
            ),
          ),
        );
    }
    const [described] = await aboutEach(tx, [row], now);
    if (!described) throw new Error('A notification without what it is about.');
    return {
      account,
      place,
      to,
      culture,
      household: row.household,
      timeZone,
      about: described.about,
      tasks: urgent.flatMap(({ name, setTimes }) => (setTimes ? [{ ...name, ...setTimes }] : [])),
      summaries,
      unsubscribe: await newUnsubscribeToken(tx, account, now),
    };
  });
}

/**
 * Gives a same-day e-mail that couldn't be sent back to its notification (ADR-0014 §5, §7), and its
 * place back to the daily ceiling: it is decided again in 5 minutes, or goes in the next morning
 * e-mail if that comes first.
 */
export async function sameDayEmailFailed(
  context: MorningEmailContext,
  {
    household,
    notification: id,
    account,
    place,
    summaries,
  }: SameDayEmailJob & Pick<PreparedSameDayEmail, 'account' | 'place' | 'summaries'>,
) {
  const now = context.clock.now();
  await inHousehold(context.db, household, async (tx) => {
    await giveBackPlace(tx, 'email', { id, account, place });
    const [given] = await tx
      .update(notifications)
      .set({ emailAfter: asDate(now), sameDayAfter: asDate(now.add(retryAfter)) })
      .where(and(eq(notifications.id, id), isNull(notifications.emailAfter)))
      .returning({ member: notifications.memberId });
    if (given) await giveBackSummaries(tx, given.member, summaries, now.add(retryAfter));
  });
}
