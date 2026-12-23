import {
  absences,
  activityLog,
  assignments,
  comparisons,
  completionCredits,
  completions,
  households,
  ledgerEntries,
  members,
  notifications,
  occurrences,
  parentalConsents,
  plans,
  profileGuardians,
  shareChanges,
  swaps,
  taskConstraints,
  tasks,
  temporaryShares,
  unavailabilities,
  type ActivityAction,
  type Transaction,
} from '@householdr/db';
import { can, householdDate } from '@householdr/domain';
import { and, asc, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { burdenTasks, memberBurdens } from '../burdens/household-burdens';
import { shownName } from '../households/former-members';

// What a household holds of one account, for its export (ADR-0012 §6, clarification). Everyone else
// appears by the name the household shows, and by nothing else of theirs (ADR-0018 §1): neither a
// value of theirs, nor the exact time of something they did, which only its day tells (§3).

/** Someone in the file: its owner, another member by name, or one who shows as a former member. */
type Person = { me: true } | { name: string } | { formerMember: true };

type MemberRow = typeof members.$inferSelect;

/**
 * The actions done to nobody. Any other was done to someone, who is no longer named once their
 * profile is deleted (ADR-0012 §6).
 */
const toNobody: ReadonlySet<ActivityAction> = new Set<ActivityAction>([
  'household.name',
  'household.timeZone',
  'household.language',
  'household.country',
  'household.started',
  'away.added',
  'away.removed',
  'one-off.added',
  'one-off.removed',
]);

/** What rendering a membership needs of its household. */
interface Household {
  /** Whether the account signs in with two factors, which head powers wait for (ADR-0010 §3). */
  twoFactor: boolean;
  person: (memberId: string | null) => Person;
  /** The day of a moment, in the household's time zone. */
  day: (at: Date) => string;
  /**
   * When something happened. The exact time only of the account's `own`: a completion it is credited
   * for (ADR-0012 §6, clarification), or something only it can have done, about nobody else. Of
   * anything else the day, as it may tell when someone else did something, such as a head who acted
   * for the member or published a plan (ADR-0018 §3).
   */
  when: (at: Date, own: boolean) => Date | string;
  today: Temporal.PlainDate;
}

/**
 * What the household of `tx` holds of account `account`, or null if the household is gone. It is
 * read in one household's own transaction, like everything else in a household (ADR-0008 §9).
 */
export async function householdExport(
  tx: Transaction,
  { account, twoFactor }: { account: string; twoFactor: boolean },
  now: Temporal.Instant,
) {
  const [household] = await tx
    .select({ name: households.name, timeZone: households.timeZone })
    .from(households);
  if (!household) return null;
  const memberships = await tx
    .select()
    .from(members)
    .where(or(eq(members.accountId, account), eq(members.formerAccountId, account)))
    .orderBy(asc(members.joinedAt), asc(members.id));
  const names = new Map(
    (await tx.select({ id: members.id, name: shownName() }).from(members)).map((m) => [
      m.id,
      m.name,
    ]),
  );
  // More than one if it left and came back.
  const own = new Set(memberships.map(({ id }) => id));
  const day = (at: Date) =>
    householdDate(
      Temporal.Instant.fromEpochMilliseconds(at.getTime()),
      household.timeZone,
    ).toString();
  const context: Household = {
    twoFactor,
    person: (id) => {
      if (id !== null && own.has(id)) return { me: true };
      const name = id === null ? null : names.get(id);
      return name ? { name } : { formerMember: true };
    },
    day,
    when: (at, exact) => (exact ? at : day(at)),
    today: householdDate(now, household.timeZone),
  };
  const guarded = await tx
    .select({ child: profileGuardians.memberId })
    .from(profileGuardians)
    .where(eq(profileGuardians.accountId, account));
  const consents = await tx
    .select({
      child: parentalConsents.memberId,
      givenAt: parentalConsents.givenAt,
      text: parentalConsents.text,
      language: parentalConsents.language,
    })
    .from(parentalConsents)
    .where(eq(parentalConsents.givenBy, account))
    .orderBy(asc(parentalConsents.givenAt));
  const parts = [];
  for (const member of memberships) parts.push(await membershipExport(tx, context, member));
  return {
    name: household.name,
    memberships: parts,
    guardianOf: guarded.map(({ child }) => context.person(child)),
    consentsGiven: consents.map(({ child, ...consent }) => ({
      child: context.person(child),
      ...consent,
    })),
  };
}

/** Everything about one of the account's memberships, current or ended. */
async function membershipExport(tx: Transaction, context: Household, member: MemberRow) {
  const { id } = member;
  const former = member.leftAt !== null;
  return {
    name: member.name,
    role: member.role,
    birthDate: member.birthDate,
    // Unknown for a member from before it was kept, who has the epoch.
    joinedOn: member.joinedAt.getTime() === 0 ? null : context.day(member.joinedAt),
    leftOn: member.leftAt && context.day(member.leftAt),
    shownAs: former && !member.showsName ? ('former member' as const) : ('name' as const),
    namedHeadByLastHead: member.namedHead,
    // Until the household starts, when the start entry lists it (ADR-0018 §5, clarification).
    correctedBeforeStart: member.correctedBeforeStart,
    share: await shareOf(tx, member),
    ...(await availabilityOf(tx, context, id)),
    constraints: await tx
      .select({ task: tasks.name, constraint: taskConstraints.constraint })
      .from(taskConstraints)
      .innerJoin(tasks, eq(tasks.id, taskConstraints.taskId))
      .where(eq(taskConstraints.memberId, id))
      .orderBy(asc(tasks.name)),
    oneOffTasksAdded: await tx
      .select({ task: tasks.name, date: tasks.once, deadline: tasks.deadline })
      .from(tasks)
      .where(eq(tasks.addedBy, id))
      .orderBy(asc(tasks.once), asc(tasks.name)),
    assignments: await assignmentsOf(tx, context, member),
    completions: await completionsOf(tx, context, id),
    swaps: await swapsOf(tx, context, id),
    ledger: (
      await tx
        .select({
          kind: ledgerEntries.kind,
          week: ledgerEntries.week,
          points: ledgerEntries.change,
          postedAt: ledgerEntries.at,
        })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.memberId, id))
        .orderBy(asc(ledgerEntries.at))
    ).map((entry) => ({ ...entry, postedAt: context.when(entry.postedAt, false) })),
    burdens: await burdensOf(tx, context, member),
    notifications: (
      await tx
        .select({ kind: notifications.kind, week: notifications.week, at: notifications.at })
        .from(notifications)
        .where(eq(notifications.memberId, id))
        .orderBy(asc(notifications.at))
    ).map((notification) => ({ ...notification, at: context.when(notification.at, false) })),
    activity: await activityOf(tx, context, member),
  };
}

/** The share a head set, if any, its changes and the temporary ones, in percent. */
async function shareOf(tx: Transaction, { id, sharePercent }: MemberRow) {
  return {
    percent: sharePercent,
    changes: await tx
      .select({ fromWeek: shareChanges.fromWeek, percent: shareChanges.percent })
      .from(shareChanges)
      .where(eq(shareChanges.memberId, id))
      .orderBy(asc(shareChanges.fromWeek)),
    temporary: await tx
      .select({
        firstDay: temporaryShares.firstDay,
        lastDay: temporaryShares.lastDay,
        percent: temporaryShares.percent,
      })
      .from(temporaryShares)
      .where(eq(temporaryShares.memberId, id))
      .orderBy(asc(temporaryShares.firstDay)),
  };
}

/** The member's days away, and the days they couldn't, which a head may have reported for them. */
async function availabilityOf(tx: Transaction, context: Household, id: string) {
  const reported = await tx
    .select({ from: unavailabilities.startsAt, until: unavailabilities.endsAt })
    .from(unavailabilities)
    .where(eq(unavailabilities.memberId, id))
    .orderBy(asc(unavailabilities.startsAt));
  return {
    absences: await tx
      .select({ firstDay: absences.firstDay, lastDay: absences.lastDay })
      .from(absences)
      .where(eq(absences.memberId, id))
      .orderBy(asc(absences.firstDay)),
    unavailable: reported.map(({ from, until }) => ({
      firstDay: context.when(from, false),
      // It ends as the day after begins, or when they could again.
      lastDay: context.when(new Date(until.getTime() - 1), false),
    })),
  };
}

/**
 * What each plan gives the member, with the points it costs them and why. A draft's only for a
 * current member who may see it in the app, as nobody else does until it is published (ADR-0006 §2,
 * clarification).
 */
function assignmentsOf(tx: Transaction, { twoFactor }: Household, { id, role, leftAt }: MemberRow) {
  const seesDrafts =
    leftAt === null && can({ id, role, hasAccount: true, twoFactor }, { action: 'plan.draft' });
  return tx
    .select({
      week: plans.weekStart,
      plan: plans.status,
      task: tasks.name,
      date: occurrences.date,
      from: assignments.windowStart,
      until: assignments.windowEnd,
      points: assignments.cost,
      reason: assignments.reason,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(eq(assignments.memberId, id), seesDrafts ? undefined : eq(plans.status, 'published')),
    )
    .orderBy(asc(assignments.windowStart), asc(tasks.name));
}

/**
 * The completions the member logged or was credited for: with the exact time of their own, and the
 * day of one they only logged for someone else (ADR-0012 §3, ADR-0018 §3).
 */
async function completionsOf(tx: Transaction, context: Household, id: string) {
  const mine = tx
    .select({ id: completionCredits.completionId })
    .from(completionCredits)
    .where(eq(completionCredits.memberId, id));
  const rows = await tx
    .select({
      completion: completions.id,
      task: tasks.name,
      date: occurrences.date,
      at: completions.at,
      loggedBy: completions.loggedBy,
      doer: completionCredits.memberId,
      points: completionCredits.points,
    })
    .from(completions)
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id))
    .where(or(eq(completions.loggedBy, id), inArray(completions.id, mine)))
    .orderBy(asc(completions.at), asc(completions.id));
  return [...Map.groupBy(rows, (row) => row.completion).values()].flatMap((credits) => {
    const [first] = credits;
    if (!first) return [];
    const own = credits.find(({ doer }) => doer === id);
    return {
      task: first.task,
      date: first.date,
      at: context.when(first.at, own !== undefined),
      loggedBy: context.person(first.loggedBy),
      doneBy: credits.map(({ doer }) => context.person(doer)),
      // Only their own: what it costs another tells how hard they find it (ADR-0003 §5).
      points: own?.points ?? null,
    };
  });
}

/** The swaps proposed by or to the member, which a head may have proposed or answered for them. */
async function swapsOf(tx: Transaction, context: Household, id: string) {
  const given = alias(assignments, 'given');
  const givenOccurrence = alias(occurrences, 'given_occurrence');
  const givenTask = alias(tasks, 'given_task');
  const taken = alias(assignments, 'taken');
  const takenOccurrence = alias(occurrences, 'taken_occurrence');
  const takenTask = alias(tasks, 'taken_task');
  const rows = await tx
    .select({
      from: swaps.fromMember,
      to: swaps.toMember,
      give: { task: givenTask.name, date: givenOccurrence.date },
      take: { task: takenTask.name, date: takenOccurrence.date },
      status: swaps.status,
      proposedAt: swaps.proposedAt,
      answeredAt: swaps.answeredAt,
    })
    .from(swaps)
    .innerJoin(given, eq(given.id, swaps.give))
    .innerJoin(givenOccurrence, eq(givenOccurrence.id, given.occurrenceId))
    .innerJoin(givenTask, eq(givenTask.id, givenOccurrence.taskId))
    .leftJoin(taken, eq(taken.id, swaps.take))
    .leftJoin(takenOccurrence, eq(takenOccurrence.id, taken.occurrenceId))
    .leftJoin(takenTask, eq(takenTask.id, takenOccurrence.taskId))
    .where(or(eq(swaps.fromMember, id), eq(swaps.toMember, id)))
    .orderBy(asc(swaps.proposedAt));
  return rows.map(({ from, to, take, proposedAt, answeredAt, ...swap }) => ({
    from: context.person(from),
    to: context.person(to),
    ...swap,
    // None for a hand-off.
    take: take.task === null ? null : take,
    proposedAt: context.when(proposedAt, false),
    answeredAt: answeredAt && context.when(answeredAt, false),
  }));
}

/**
 * The member's own answers in the comparison game, and the burdens they lead to. Those of a former
 * member went as they left (ADR-0012 §5).
 */
async function burdensOf(tx: Transaction, context: Household, member: MemberRow) {
  if (member.leftAt !== null) return { answers: [], estimates: [] };
  const harder = alias(tasks, 'harder');
  const easier = alias(tasks, 'easier');
  const list = await burdenTasks(tx, context.today);
  const { estimates } = await memberBurdens(tx, member.id, list);
  return {
    answers: (
      await tx
        .select({ harder: harder.name, easier: easier.name, answeredAt: comparisons.answeredAt })
        .from(comparisons)
        .innerJoin(harder, eq(harder.id, comparisons.harderTaskId))
        .innerJoin(easier, eq(easier.id, comparisons.easierTaskId))
        .where(eq(comparisons.memberId, member.id))
        .orderBy(asc(comparisons.answeredAt))
    ).map((answer) => ({ ...answer, answeredAt: context.when(answer.answeredAt, true) })),
    estimates: list.map(({ id, name }) => ({ task: name, burden: estimates.get(id)?.burden ?? 1 })),
  };
}

/**
 * The activity log's entries by or about the member, up to when their membership ended (ADR-0012
 * §6, clarification). The one that they were removed says so without who did it: the log makes
 * power visible inside a household they are no longer in. What was set before the start is listed
 * whole for whoever started the household, and as far as it is about them for anyone else.
 */
async function activityOf(tx: Transaction, context: Household, { id, leftAt }: MemberRow) {
  const rows = await tx
    .select()
    .from(activityLog)
    .where(
      or(
        eq(activityLog.actorId, id),
        eq(activityLog.subjectId, id),
        and(eq(activityLog.action, 'household.started'), isNotNull(activityLog.setBeforeStart)),
      ),
    )
    .orderBy(asc(activityLog.at), asc(activityLog.id));
  return rows.flatMap(({ at, actorId, subjectId, action, taskName, setBeforeStart }) => {
    if (leftAt && at > leftAt) return [];
    const byMe = actorId === id;
    const before = Object.entries(setBeforeStart ?? {})
      .map(([what, ids]: [string, string[]]) => ({
        what,
        for: ids.filter((listed) => byMe || listed === id).map(context.person),
      }))
      .filter((set) => set.for.length > 0);
    if (!byMe && subjectId !== id && before.length === 0) return [];
    const toSomeone = !toNobody.has(action);
    return [
      {
        action,
        at: context.when(at, byMe && (!toSomeone || subjectId === id)),
        ...(action === 'member.removed' && subjectId === id ? {} : { by: context.person(actorId) }),
        ...(toSomeone && { member: context.person(subjectId) }),
        ...(taskName !== null && { task: taskName }),
        ...(before.length > 0 && { setBeforeStart: before }),
      },
    ];
  });
}
