import {
  accounts,
  accountSuspended,
  households,
  inHousehold,
  members,
  notificationPreferences,
  notifications,
  ownAddress,
  occurrences,
  openHouseholds,
  plans,
  queueJob,
  tasks,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import {
  channelsFor,
  choiceFor,
  emailTime,
  householdDate,
  isTooLate,
  listedInMorning,
  mornings,
  readyAt,
  remindedOccurrences,
  type HouseholdReminders,
  type NotificationKind,
  type QuietHours,
} from '@householdr/domain';
import {
  and,
  arrayContains,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  not,
  notInArray,
  sql,
} from 'drizzle-orm';
import { flagsFor } from '../flags/values';
import { eachHousehold } from '../households/each-household';
import { planningOf } from '../plans/planning';
import type { Clock, Logger } from '../ports';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import {
  aboutEach,
  closedQuestions,
  namesOf,
  type NotificationAbout,
  type ReminderWindow,
} from './about';
import { countToTell } from './daily-overview';
import { quietHoursOf, savedOf, type SavedPreferences } from './preferences';
import { remindersOf, unlist } from './reminders';
import { isReleased } from './released';
import type { PushDeliveryContext } from './push-context';
import { newUnsubscribeToken } from './unsubscribe';
import {
  giveBackSummaries,
  membersToSummarise,
  takeSummaries,
  type WeekSummary,
} from './week-summary';
import { workingPush } from './working-push';

/**
 * What the morning e-mails need: what delivering pushes needs, since whether a member has working
 * push decides whether they get the e-mail fallback (ADR-0014 §5).
 */
export type MorningEmailContext = PushDeliveryContext;

/** A member's morning e-mail from a household, as its job names it. */
interface MorningEmailJob {
  household: string;
  member: string;
}

/** How long a morning e-mail that failed waits before it is tried again (ADR-0014 §7). */
const retryAfter = Temporal.Duration.from({ minutes: 5 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());

/**
 * Whether morning e-mails say what the day has, its reminders and the daily overview: while they
 * aren't switched off (ADR-0015 §4).
 */
export const listsTheDay = ({ flags }: Pick<MorningEmailContext, 'flags'>) =>
  flags.isOn('morning-email');

/** A member with an account, whose first list of the day's reminders isn't planned yet. */
const isUnplanned = and(isNotNull(members.accountId), isNull(members.remindersEmailAfter));

/**
 * Plans the household's first lists of the day's reminders (ADR-0014 §5, clarification): each with
 * the member's next morning e-mail, never in the middle of a day. While lists are off, the nightly
 * clean-up makes the next one a first again; turned off and on before it ran, they can come late
 * that day, as after an outage.
 */
async function planFirstLists(tx: Transaction, clock: Clock) {
  const { calendar } = await planningOf(tx, { lock: true });
  const now = clock.now();
  const rows = await tx
    .select({
      member: members.id,
      quietStart: notificationPreferences.quietStart,
      quietEnd: notificationPreferences.quietEnd,
    })
    .from(members)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(isUnplanned);
  for (const { member, ...quiet } of rows) {
    const { today, tomorrow } = mornings(now, quietHoursOf(quiet), calendar.timeZone);
    // Exactly as today's comes, it is still the next one.
    const isPast = Temporal.Instant.compare(today, now) < 0;
    await tx
      .update(members)
      .set({ remindersEmailAfter: asDate(isPast ? tomorrow : now) })
      .where(eq(members.id, member));
  }
}

/**
 * The household's members with an account for whom the day's reminders are due to be listed at
 * `now` (ADR-0014 §5, clarification): once a day, from when today's morning e-mail comes, however
 * late the worker is.
 */
async function membersToList(tx: Transaction, now: Temporal.Instant, timeZone: string) {
  const rows = await tx
    .select({
      member: members.id,
      quietStart: notificationPreferences.quietStart,
      quietEnd: notificationPreferences.quietEnd,
    })
    .from(members)
    .leftJoin(notificationPreferences, eq(notificationPreferences.accountId, members.accountId))
    .where(and(isNotNull(members.accountId), lte(members.remindersEmailAfter, asDate(now))));
  return rows.flatMap(({ member, ...quiet }) => {
    const { today } = mornings(now, quietHoursOf(quiet), timeZone);
    return Temporal.Instant.compare(today, now) <= 0 ? [member] : [];
  });
}

/**
 * Queues a job for each member whose morning e-mail from a household is due, while it is switched on
 * (ADR-0014 §5, clarification, ADR-0015 §4): the member has a notification it may still take, and
 * their quiet hours ended since it came, in the household's time zone; or, once reminders are
 * released, the day's are due to be listed for them (`membersToList`); or a summary of their week is
 * due (`membersToSummarise`). Each is keyed by its member, so a tick that runs twice queues it once
 * (CODE-19). It visits every household not closed: one still in setup has no plans, but its last head
 * may leave naming the next (ADR-0010 §3). One household's error doesn't keep the others' e-mails
 * from being queued (`eachHousehold`).
 */
export async function queueDueEmails(
  context: MorningEmailContext & { queue: JobQueue; logger: Logger },
) {
  if (!context.flags.isOn('morning-email')) return;
  const now = context.clock.now();
  const failure = { logger: context.logger, event: 'morning-emails.failed' };
  await eachHousehold(await openHouseholds(context.db), failure, (household) =>
    inHousehold(context.db, household, async (tx) => {
      const [zone] = await tx.select({ timeZone: households.timeZone }).from(households);
      if (!zone) return;
      const waiting = await tx
        .select({
          member: notifications.memberId,
          account: members.accountId,
          at: notifications.at,
          kind: notifications.kind,
        })
        .from(notifications)
        .innerJoin(members, eq(members.id, notifications.memberId))
        .where(
          and(isNotNull(notifications.emailAfter), lte(notifications.emailAfter, asDate(now))),
        );
      const preferences = new Map<string, SavedPreferences>();
      const due = new Set<string>();
      for (const { member, account, at, kind } of waiting) {
        if (!account || due.has(member)) continue;
        const saved = preferences.get(account) ?? (await savedOf(tx, account));
        preferences.set(account, saved);
        const comes = emailTime(readyAt(kind, asInstant(at)), saved.quietHours, zone.timeZone);
        if (Temporal.Instant.compare(comes, now) <= 0) due.add(member);
      }
      if (listsTheDay({ flags: flagsFor(context.flags, household) })) {
        const [unplanned] = await tx
          .select({ id: members.id })
          .from(members)
          .where(isUnplanned)
          .limit(1);
        if (unplanned) await planFirstLists(tx, context.clock);
        for (const member of await membersToList(tx, now, zone.timeZone)) due.add(member);
      }
      for (const member of await membersToSummarise(tx, context, now, zone.timeZone)) {
        due.add(member);
      }
      for (const member of due) {
        await queueJob(context.queue, tx, 'morning-email', { household, member });
      }
    }),
  );
}

/** A morning e-mail to send now: to whom, and what it says, for the worker to write. */
export interface PreparedEmail {
  /** The address the account signs in with (ADR-0014 §5, clarification). */
  to: string;
  /** The account's culture, such as `nl-BE`, to write it in (ADR-0014 §6). */
  culture: string;
  household: string;
  /** The household's, which its times are read in (ADR-0014 §6). */
  timeZone: string;
  /** The day it comes, in the household's time zone. */
  day: Temporal.PlainDate;
  /** The fixed tasks whose first reminder is due before the next one, soonest first. */
  reminders: ReminderWindow[];
  /** What they have to do in each plan just published, if they chose the summary (§2). */
  summaries: WeekSummary[];
  /** What each notification is about, in the order they came, after the daily overview. */
  notifications: NotificationAbout[];
  /** The notifications it takes, to give back if sending it fails. */
  taken: string[];
  /** The occurrences of `reminders`, to give back too. */
  listed: string[];
  /** Whether it has the daily overview, to give back too. */
  overview: boolean;
  /** Its unsubscribe link's token, made for this e-mail (ADR-0014 §6, clarification). */
  unsubscribe: string;
}

/** A member's morning: when it is, and what its times are read in. */
interface Morning {
  now: Temporal.Instant;
  quiet: QuietHours;
  timeZone: string;
}

/**
 * Whether the day's reminders are to be listed for member `memberId` now, once each morning: it is
 * claimed for the day, whether they get any by e-mail or not, so a job that runs again finds none.
 */
async function claimList(tx: Transaction, memberId: string, { now, quiet, timeZone }: Morning) {
  const { today, tomorrow } = mornings(now, quiet, timeZone);
  if (Temporal.Instant.compare(today, now) > 0) return false;
  const claimed = await tx
    .update(members)
    .set({ remindersEmailAfter: asDate(tomorrow) })
    .where(and(eq(members.id, memberId), lte(members.remindersEmailAfter, asDate(now))))
    .returning({ id: members.id });
  return claimed.length > 0;
}

/**
 * Forgets that a morning e-mail listed an occurrence for member `memberId` who no longer has it, nor
 * is reminded of it for someone else, as their list for the day is claimed: one that comes back to
 * them wasn't in the last one (ADR-0014 §5, clarification).
 */
async function forgetLost(tx: Transaction, memberId: string, planned: HouseholdReminders) {
  const theirs = remindedOccurrences(planned, memberId);
  await unlist(
    tx,
    memberId,
    notInArray(
      occurrences.id,
      theirs.map(({ id }) => id),
    ),
  );
}

/**
 * Takes the occurrences of `planned` that the morning e-mail lists for member `memberId` and none
 * listed for them before as the same member's (ADR-0014 §5, clarification), as they are now, each
 * with its window. Work that changed hands without notice isn't e-mailed that day (§2,
 * clarification).
 */
async function takeReminders(
  tx: Transaction,
  memberId: string,
  planned: Awaited<ReturnType<typeof remindersOf>>,
  { now, quiet, timeZone }: Morning,
) {
  const { next } = mornings(now, quiet, timeZone);
  const today = householdDate(now, timeZone).toString();
  const mayList = planned.occurrences.filter(({ unlistedOn }) => unlistedOn !== today);
  const due = listedInMorning({ ...planned, occurrences: mayList }, memberId, { now, next });
  if (due.length === 0) return [];
  const nameOf = new Map<string, TaskName>();
  for (const [member, theirs] of Map.groupBy(due, (occurrence) => occurrence.member)) {
    if (member === null) continue;
    // Who was told of it as someone else's wasn't told whose it is now (§2, clarification).
    const sameMember = sql`${occurrences.listedFor} is not distinct from ${member}::uuid`;
    const taken = await tx
      .update(occurrences)
      .set({
        listedFor: member,
        listedTo: sql`case when ${sameMember} then ${occurrences.listedTo} else '{}' end || ${memberId}::uuid`,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, occurrences.taskId),
          inArray(
            occurrences.id,
            theirs.map(({ id }) => id),
          ),
          not(and(sameMember, arrayContains(occurrences.listedTo, [memberId])) ?? sameMember),
        ),
      )
      .returning({ id: occurrences.id, name: tasks.name, template: tasks.template });
    for (const { id, ...task } of taken) nameOf.set(id, taskNameOf(task));
  }
  const others = due.flatMap(({ member }) => (member && member !== memberId ? [member] : []));
  const memberName = await namesOf(tx, [...new Set(others)]);
  return due.flatMap(({ id, start, end, member }) => {
    const name = nameOf.get(id);
    if (name === undefined) return [];
    const of = member === null ? undefined : memberName.get(member);
    return [{ id, task: { ...name, start, end, ...(of ? { member: of } : {}) } }];
  });
}

/**
 * Decides a member's morning e-mail from a household, now that it is due (ADR-0014 §3, §5,
 * clarifications), and returns it to send, or null. It takes each notification whose e-mail time has
 * come, in the order they came, and says those the member gets by e-mail, or by the fallback for
 * push: none for a child, none a day after the notification, and none of a kind not yet released
 * (CODE-20). One whose same-day e-mail went already isn't among them (§5, clarification). With them,
 * it lists the day's reminders for a member who gets those by e-mail, while they are switched on:
 * every fixed task of theirs, or of someone whose reminders they get (§2, clarification), whose first
 * reminder is due before the next one, once each, but none due while they can't (§5, clarifications).
 * For a member who chose it, it has a summary of their week in place of the notification that its
 * plan is published (§2, clarification). For a member who gets the daily overview by e-mail, it says
 * how many tasks they have today, and how many can wait and by when (ADR-0046). What it takes is taken off the notifications first, so a job
 * that runs again never sends it twice (ADR-0014 §7); there is none while it is switched off
 * (ADR-0015 §4).
 */
export async function prepareMorningEmail(
  context: MorningEmailContext,
  job: MorningEmailJob,
): Promise<PreparedEmail | null> {
  return inHousehold(context.db, job.household, async (tx) => {
    // Held while the day's tasks are read, so that none changes hands meanwhile: whatever moves one
    // in a published plan takes it too.
    if (listsTheDay(context)) await planningOf(tx, { lock: true });
    const now = context.clock.now();
    const [member] = await tx
      .select({
        role: members.role,
        account: members.accountId,
        household: households.name,
        timeZone: households.timeZone,
      })
      .from(members)
      .innerJoin(households, eq(households.id, members.householdId))
      .where(eq(members.id, job.member));
    if (!member?.account) return null;
    // Held from before its address is read until the e-mail's unsubscribe link is made, so that the
    // link is always for the address the e-mail goes to (ADR-0028 §1).
    const [account] = await tx
      .select({
        to: ownAddress,
        culture: accounts.culture,
        suspended: accountSuspended(accounts.id),
      })
      .from(accounts)
      .where(eq(accounts.id, member.account))
      .for('key share');
    if (!account) return null;
    const { to } = account;
    const rows = await tx
      .select({
        id: notifications.id,
        kind: notifications.kind,
        at: notifications.at,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        swapId: notifications.swapId,
        changed: notifications.changed,
        reminded: notifications.reminded,
        later: notifications.later,
        subjectId: notifications.subjectId,
        memberId: notifications.memberId,
      })
      .from(notifications)
      // One about a plan goes with it (`notifications_plan`); one about being named head has none.
      // One about the membership is never e-mailed: it is in the app alone (ADR-0018 §8).
      .leftJoin(
        plans,
        and(
          eq(plans.householdId, notifications.householdId),
          eq(plans.weekStart, notifications.week),
        ),
      )
      .where(
        and(eq(notifications.memberId, job.member), lte(notifications.emailAfter, asDate(now))),
      )
      .orderBy(asc(notifications.at), asc(notifications.id))
      .for('update', { of: notifications });
    const preferences = await savedOf(tx, member.account);
    const morning = { now, quiet: preferences.quietHours, timeZone: member.timeZone };
    const lists = listsTheDay(context) && (await claimList(tx, job.member, morning));
    const due = rows.filter(
      ({ kind, at }) =>
        Temporal.Instant.compare(
          emailTime(readyAt(kind, asInstant(at)), preferences.quietHours, member.timeZone),
          now,
        ) <= 0,
    );
    const taken = await takeSummaries(
      tx,
      context,
      {
        member: job.member,
        role: member.role,
        since: preferences.weekSummarySince,
        quiet: preferences.quietHours,
        timeZone: member.timeZone,
      },
      now,
    );
    if (due.length === 0 && !lists && taken.length === 0) return null;
    await tx
      .update(notifications)
      .set({ emailAfter: null, sameDayAfter: null })
      .where(
        inArray(
          notifications.id,
          due.map(({ id }) => id),
        ),
      );
    if (!context.flags.isOn('morning-email')) return null;
    const hasPush =
      context.pushOffered &&
      context.flags.isOn('push-notifications') &&
      (await workingPush(tx, member.account, now)).length > 0;
    const isEmailed = (kind: NotificationKind) =>
      // Nothing is sent to a suspended account (§2, clarification), nor to a managed one, which has
      // no address of its own (§3, clarification).
      !account.suspended &&
      to !== null &&
      channelsFor(kind, {
        choice: choiceFor(kind, preferences.channels),
        child: member.role === 'child',
        hasPush,
        emailFallback: preferences.emailFallback,
      }).email;
    // A question answered since is left out, as its push would be.
    const closed = await closedQuestions(tx, due, now);
    const told = due.filter(
      ({ id, kind, at }) =>
        !closed.has(id) &&
        !isTooLate(readyAt(kind, asInstant(at)), now) &&
        isReleased(kind, context.flags) &&
        isEmailed(kind),
    );
    const planned = lists && context.flags.isOn('reminders') ? await remindersOf(tx, now) : null;
    if (planned) await forgetLost(tx, job.member, planned);
    const reminders =
      planned && isEmailed('reminder.due')
        ? await takeReminders(tx, job.member, planned, morning)
        : [];
    const summaries = account.suspended ? [] : taken;
    // Counted now, as its own time may be later (§2, §5, clarifications).
    const overview =
      lists && isEmailed('daily.overview') ? await countToTell(tx, job.member, now) : null;
    const nothing =
      told.length === 0 && reminders.length === 0 && summaries.length === 0 && !overview;
    if (to === null || nothing) return null;
    // The summary says that the plan is published, so nothing else does.
    const summarised = new Set(summaries.map(({ week }) => week.first.toString()));
    const said = told.filter(
      ({ kind, weekStart }) => kind !== 'plan.published' || !summarised.has(weekStart ?? ''),
    );
    return {
      to,
      culture: account.culture,
      household: member.household,
      timeZone: member.timeZone,
      day: now.toZonedDateTimeISO(member.timeZone).toPlainDate(),
      reminders: reminders.map(({ task }) => task),
      summaries,
      notifications: [
        ...(overview
          ? [
              {
                kind: 'daily.overview' as const,
                count: overview.today.length,
                later: overview.later,
              },
            ]
          : []),
        ...(await aboutEach(tx, said, now)).map(({ about }) => about),
      ],
      taken: told.map(({ id }) => id),
      listed: reminders.map(({ id }) => id),
      overview: overview !== null,
      unsubscribe: await newUnsubscribeToken(tx, member.account, now),
    };
  });
}

/**
 * Gives a morning e-mail that couldn't be sent back to the notifications and the day's reminders it
 * took, which a later e-mail tries again in 5 minutes: the notifications while they still exist and
 * are less than a day old, the reminders and the summary of the week as they are then (ADR-0014 §5,
 * §7, clarifications).
 */
export async function morningEmailFailed(
  context: MorningEmailContext,
  job: MorningEmailJob & Pick<PreparedEmail, 'taken' | 'listed' | 'overview' | 'summaries'>,
) {
  await inHousehold(context.db, job.household, async (tx) => {
    if (job.listed.length > 0) await planningOf(tx, { lock: true });
    const later = context.clock.now().add(retryAfter);
    const again = asDate(later);
    await giveBackSummaries(tx, job.member, job.summaries, later);
    if (job.listed.length > 0 || job.overview) {
      await tx
        .update(members)
        .set({ remindersEmailAfter: again })
        .where(eq(members.id, job.member));
    }
    if (job.listed.length > 0) {
      await unlist(tx, job.member, inArray(occurrences.id, [...job.listed]));
    }
    if (job.taken.length === 0) return;
    await tx
      .update(notifications)
      .set({ emailAfter: again })
      .where(and(inArray(notifications.id, [...job.taken]), isNull(notifications.emailAfter)));
  });
}
