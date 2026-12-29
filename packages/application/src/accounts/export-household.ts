import {
  absences,
  availabilityPatterns,
  activityLog,
  assignments,
  comparisons,
  completionCredits,
  completions,
  feedback,
  headProposals,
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
  scheduleDate,
} from '@householdr/db';
import { can, householdDate, wholePoints, type TemplateKey } from '@householdr/domain';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { burdenTasks, memberBurdens } from '../burdens/household-burdens';
import { isSinceUnlinked } from '../households/account-link';
import { shownName } from '../households/former-members';
import { taskNameLogged, taskNameOf, type TaskName } from '../tasks/task-name';

// What a household holds of one account, for its export (ADR-0012 §6, clarifications). Everyone else
// appears by the name the household shows while the account is in it, and as a member once it isn't,
// and by nothing else of theirs (ADR-0018 §1): neither a value of theirs, nor the exact time of
// something they did, which only its day tells (§3). Points are whole, as the app shows them (ADR-0002
// §6, clarification).

/**
 * Someone in the file: its owner, another member by name, or one who shows as a former member. In a
 * household the account isn't in, anyone else is only a member.
 */
type Person = { me: true } | { name: string } | { formerMember: true } | { member: true };

/** Who gave a consent: a guardian who was never in the household has no name there (ADR-0010 §9). */
type Giver = Person | { otherGuardian: true };

/** By what the file says of them: its owner, then the others by name, then those without one. */
function byShown(a: Person, b: Person): number {
  const place = (person: Person) => ('me' in person ? 0 : 'name' in person ? 1 : 2);
  if ('name' in a && 'name' in b) return a.name.localeCompare(b.name);
  return place(a) - place(b);
}

type MemberRow = typeof members.$inferSelect;

/** Says a catalogue task's name, as use cases hold no translated text (CODE-26). */
export type TemplateName = (template: TemplateKey, culture: string) => string;

/** The columns that name a task: its own name or, until a head renames it, its template's. */
const namedBy = <Name, Template>(task: { name: Name; template: Template }) => ({
  name: task.name,
  template: task.template,
});

/** By name, as far as the database can tell: own names first, then templates. */
const byTask = [asc(tasks.name), asc(tasks.template)];

/**
 * The actions done to nobody. Any other was done to someone, who is no longer named once their
 * profile is deleted (ADR-0012 §6).
 */
const toNobody: ReadonlySet<ActivityAction> = new Set<ActivityAction>([
  'household.name',
  'household.timeZone',
  'household.language',
  'household.country',
  'household.planTimes',
  'household.rebalance',
  'household.weekStart',
  'household.helpImprove',
  'household.started',
  'away.added',
  'away.removed',
  'deletion.started',
  'deletion.confirmed',
  'deletion.cancelled',
  'deletion.restored',
  'one-off.added',
  'one-off.removed',
]);

/** What rendering a membership needs of its household. */
interface Household {
  /** Whether the account signs in with two factors, which head powers wait for (ADR-0010 §3). */
  twoFactor: boolean;
  person: (memberId: string | null) => Person;
  /** A task by its name (ADR-0012 §6, clarification), as the account reads it (ADR-0016 §6). */
  task: (name: TaskName) => string;
  /** The day of a moment, in the household's time zone. */
  day: (at: Date) => string;
  /**
   * When something happened. The exact time only of the account's `own`: a completion it is credited
   * for (ADR-0012 §6, clarification), or something only it can have done, about nobody else. Of
   * anything else the day, as it may tell when someone else did something, such as a head who acted
   * for the member or published a plan (ADR-0018 §3). For a guardian, always the day.
   */
  when: (at: Date, own: boolean) => Date | string;
  /** Whether the exact times are left out, as the file is for a guardian (ADR-0012 §3). */
  daysOnly: boolean;
  today: Temporal.PlainDate;
}

/** The consents `account` gave in the household of `tx`, for children `person` says. */
async function consentsOf(tx: Transaction, account: string, person: Household['person']) {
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
  return consents.map(({ child, ...consent }) => ({ child: person(child), ...consent }));
}

/**
 * The consents given for the child whose account `account` is, about the profiles `own` it has or had
 * in the household, each on its day and with who gave it as the household shows them (ADR-0012 §6,
 * clarifications): the account's, and those that stay with a profile it was linked to later (ADR-0010
 * §9), which are no account's; never another account's. What a record keeps once that person's
 * account is deleted is shown to nobody (§2).
 */
async function consentsForMe(
  tx: Transaction,
  { day, person }: Household,
  account: string,
  own: ReadonlySet<string>,
) {
  const consents = await tx
    .select({
      givenAt: parentalConsents.givenAt,
      givenBy: parentalConsents.givenBy,
      text: parentalConsents.text,
      language: parentalConsents.language,
    })
    .from(parentalConsents)
    .where(
      and(
        or(eq(parentalConsents.childAccountId, account), isNull(parentalConsents.childAccountId)),
        inArray(parentalConsents.memberId, [...own]),
      ),
    )
    .orderBy(asc(parentalConsents.givenAt), asc(parentalConsents.id));
  const givers = consents.flatMap(({ givenBy }) => givenBy ?? []);
  const memberships = await tx
    .select({ id: members.id, account: accountOnce })
    .from(members)
    .where(inArray(accountOnce, givers))
    // The one they have now comes last, or else the one that ended last.
    .orderBy(sql`${members.leftAt} asc nulls last`);
  const memberOf = new Map(memberships.map((member) => [member.account, member.id]));
  const giver = (id: string | null): Giver => {
    const member = id === null ? undefined : memberOf.get(id);
    return member === undefined ? { otherGuardian: true } : person(member);
  };
  return consents.map(({ givenAt, givenBy, ...consent }) => ({
    givenOn: day(givenAt),
    givenBy: giver(givenBy),
    ...consent,
  }));
}

/** The account a member has, or had while they were in the household. */
const accountOnce = sql<string | null>`coalesce(${members.accountId}, ${members.formerAccountId})`;

/**
 * A list's entries by the household's day (ADR-0018 §3): of a day first those that show only it, by
 * what they show, then the account's own by time. Each is made with its moment and whether it is the
 * account's `own`, as `when` takes them.
 */
function byDay<Entry>(
  { day, daysOnly }: Household,
  entries: readonly { at: Date; own: boolean; entry: Entry }[],
): Entry[] {
  return entries
    .map(({ at, own, entry }) => {
      const within = own && !daysOnly ? `own ${at.toISOString()}` : `day ${JSON.stringify(entry)}`;
      return { entry, order: `${day(at)} ${within}` };
    })
    .sort((a, b) => (a.order < b.order ? -1 : Number(a.order > b.order)))
    .map(({ entry }) => entry);
}

/**
 * What the household of `tx` holds of account `account`. Of a deleted household that is the consents
 * the account gave, while their records are kept, without its name (ADR-0012 §5, §6, clarifications),
 * or null if there are none. It is read in one household's own transaction, like everything else in
 * a household (ADR-0008 §9).
 */
export async function householdExport(
  tx: Transaction,
  {
    account,
    twoFactor,
    templateName,
    daysOnly = false,
  }: {
    account: string;
    twoFactor: boolean;
    templateName: (template: TemplateKey) => string;
    daysOnly?: boolean;
  },
  now: Temporal.Instant,
) {
  const [household] = await tx
    .select({ name: households.name, timeZone: households.timeZone })
    .from(households);
  if (!household) {
    const consentsGiven = await consentsOf(tx, account, () => ({ member: true }));
    if (consentsGiven.length === 0) return null;
    return { name: null, memberships: [], guardianOf: [], consentsGiven, consentsForMe: [] };
  }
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
  const inIt = memberships.some(({ leftAt }) => leftAt === null);
  const day = (at: Date) =>
    householdDate(
      Temporal.Instant.fromEpochMilliseconds(at.getTime()),
      household.timeZone,
    ).toString();
  const context: Household = {
    twoFactor,
    person: (id) => {
      if (id !== null && own.has(id)) return { me: true };
      // The others by name only while the account shares the household (ADR-0012 §6, clarification).
      if (!inIt) return { member: true };
      const name = id === null ? null : names.get(id);
      return name ? { name } : { formerMember: true };
    },
    task: ({ name, template }) => name ?? templateName(template),
    day,
    when: (at, exact) => (exact && !daysOnly ? at : day(at)),
    daysOnly,
    today: householdDate(now, household.timeZone),
  };
  const guarded = await tx
    .select({ child: profileGuardians.memberId })
    .from(profileGuardians)
    .where(eq(profileGuardians.accountId, account));
  const parts = [];
  for (const member of memberships) parts.push(await membershipExport(tx, context, member));
  return {
    // Not of a household it was never a member of, nor of one that keeps no membership of theirs any more
    // (ADR-0012 §6, clarification).
    name: memberships.length > 0 ? household.name : null,
    memberships: parts,
    guardianOf: guarded.map(({ child }) => context.person(child)),
    consentsGiven: await consentsOf(tx, account, context.person),
    consentsForMe: await consentsForMe(tx, context, account, own),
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
    agreedToDeleteHousehold: member.agreedToDelete,
    headProposals: await headProposalsOf(tx, context, id),
    // Until the household starts, when the start entry lists it (ADR-0018 §5, clarification).
    correctedBeforeStart: member.correctedBeforeStart,
    firstRoundOver: member.firstRoundOver,
    share: await shareOf(tx, member),
    completionsNeedApproval: member.needsApproval,
    ...(await availabilityOf(tx, context, id)),
    constraints: (
      await tx
        .select({ task: namedBy(tasks), constraint: taskConstraints.constraint })
        .from(taskConstraints)
        .innerJoin(tasks, eq(tasks.id, taskConstraints.taskId))
        .where(eq(taskConstraints.memberId, id))
        .orderBy(...byTask)
    ).map(({ task, constraint }) => ({ task: context.task(taskNameOf(task)), constraint })),
    oneOffTasksAdded: (
      await tx
        .select({ task: namedBy(tasks), date: tasks.once, deadline: tasks.deadline })
        .from(tasks)
        .where(eq(tasks.addedBy, id))
        .orderBy(asc(tasks.once), ...byTask)
    ).map(({ task, ...days }) => ({ task: context.task(taskNameOf(task)), ...days })),
    assignments: await assignmentsOf(tx, context, member),
    completions: await completionsOf(tx, context, member),
    swaps: await swapsOf(tx, context, id),
    ledger: (
      await tx
        .select({
          kind: ledgerEntries.kind,
          week: ledgerEntries.week,
          points: ledgerEntries.change,
          postedAt: ledgerEntries.at,
          correctedBy: ledgerEntries.correctedBy,
          reason: ledgerEntries.reason,
        })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.memberId, id))
        .orderBy(asc(ledgerEntries.at))
    ).map(({ kind, week, points, postedAt, correctedBy, reason }) => ({
      kind,
      points: wholePoints(points),
      postedAt: context.when(postedAt, false),
      ...(kind === 'correction' ? { by: context.person(correctedBy), reason } : { week }),
    })),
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

/** When the member is normally here, their days away, and the days they couldn't, which a head may have reported for them. */
async function availabilityOf(tx: Transaction, context: Household, id: string) {
  const reported = await tx
    .select({ from: unavailabilities.startsAt, until: unavailabilities.endsAt })
    .from(unavailabilities)
    .where(eq(unavailabilities.memberId, id))
    .orderBy(asc(unavailabilities.startsAt));
  const patterns = await tx
    .select()
    .from(availabilityPatterns)
    .where(eq(availabilityPatterns.memberId, id))
    .orderBy(asc(availabilityPatterns.firstDay));
  return {
    // When they were normally here, on the days each counted.
    patterns: patterns.map(({ kind, days, start, toDay, fromTime, toTime, firstDay, lastDay }) => ({
      kind,
      days,
      start,
      toDay,
      fromTime,
      toTime,
      firstDay,
      lastDay,
    })),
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
async function assignmentsOf(
  tx: Transaction,
  { twoFactor, task: say }: Household,
  { id, role, leftAt, unlinkedAt }: MemberRow,
) {
  const seesDrafts =
    leftAt === null && can({ id, role, hasAccount: true, twoFactor }, { action: 'plan.draft' });
  const rows = await tx
    .select({
      week: plans.weekStart,
      plan: plans.status,
      draftedAt: plans.draftedAt,
      task: namedBy(tasks),
      date: scheduleDate,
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
    .orderBy(asc(assignments.windowStart), ...byTask);
  return rows.map(({ task, draftedAt, points, ...row }) => ({
    ...row,
    task: say(taskNameOf(task)),
    points: points !== null && isSinceUnlinked(draftedAt, unlinkedAt) ? wholePoints(points) : null,
  }));
}

/**
 * The completions the member logged or was credited for: with the exact time of their own, and the
 * day of one they only logged for someone else (ADR-0012 §3, ADR-0018 §3), or did before another
 * account was unlinked (ADR-0030 §3).
 */
async function completionsOf(tx: Transaction, context: Household, { id, unlinkedAt }: MemberRow) {
  const mine = tx
    .select({ id: completionCredits.completionId })
    .from(completionCredits)
    .where(eq(completionCredits.memberId, id));
  const rows = await tx
    .select({
      completion: completions.id,
      task: namedBy(tasks),
      date: occurrences.date,
      at: completions.at,
      loggedBy: completions.loggedBy,
      doer: completionCredits.memberId,
      points: completionCredits.points,
      approval: completionCredits.approval,
    })
    .from(completions)
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id))
    .where(or(eq(completions.loggedBy, id), inArray(completions.id, mine)))
    .orderBy(asc(completions.at), asc(completions.id));
  const entries = [...Map.groupBy(rows, (row) => row.completion).values()].flatMap((credits) => {
    const [first] = credits;
    if (!first) return [];
    const credit = credits.find(({ doer }) => doer === id);
    const own = credit !== undefined && isSinceUnlinked(first.at, unlinkedAt);
    const entry = {
      task: context.task(taskNameOf(first.task)),
      date: first.date,
      at: context.when(first.at, own),
      loggedBy: context.person(first.loggedBy),
      doneBy: credits.map(({ doer }) => context.person(doer)).sort(byShown),
      // Only their own: what it costs another tells how hard they find it (ADR-0003 §5), also
      // whoever's account was linked before (ADR-0030 §3).
      points: own ? wholePoints(credit.points) : null,
      // Of whatever this member is credited with, whichever account was linked then; never of what
      // is credited to others alone.
      waitsForApproval: credit ? credit.approval === 'pending' : null,
    };
    return [{ at: first.at, own, entry }];
  });
  return byDay(context, entries);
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
      give: namedBy(givenTask),
      giveOn: givenOccurrence.date,
      // Apart, as drizzle drops a left join's object whose first column is null, such as this name.
      takeName: takenTask.name,
      takeTemplate: takenTask.template,
      takeOn: takenOccurrence.date,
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
  return rows.map((row) => {
    const { give, giveOn, takeName, takeTemplate, takeOn, status, proposedAt, answeredAt } = row;
    const takeTask = { name: takeName, template: takeTemplate };
    return {
      from: context.person(row.from),
      to: context.person(row.to),
      give: { task: context.task(taskNameOf(give)), date: giveOn },
      // None for a hand-off.
      take: takeOn === null ? null : { task: context.task(taskNameOf(takeTask)), date: takeOn },
      status,
      proposedAt: context.when(proposedAt, false),
      answeredAt: answeredAt && context.when(answeredAt, false),
    };
  });
}

/** The proposals as head by or to the member that wait for an answer (ADR-0010 §3). */
async function headProposalsOf(tx: Transaction, context: Household, id: string) {
  const rows = await tx
    .select({
      from: headProposals.proposedBy,
      to: headProposals.memberId,
      stepsDown: headProposals.stepsDown,
    })
    .from(headProposals)
    .where(or(eq(headProposals.proposedBy, id), eq(headProposals.memberId, id)))
    .orderBy(asc(headProposals.id));
  return rows.map(({ from, to, stepsDown }) => ({
    from: context.person(from),
    to: context.person(to),
    stepsDown,
  }));
}

/**
 * The member's own answers in the comparison game, how tasks were for them right after they did them
 * (ADR-0003 §3b), and the burdens these lead to. Those of a former
 * member went as they left (ADR-0012 §5).
 */
async function burdensOf(tx: Transaction, context: Household, member: MemberRow) {
  if (member.leftAt !== null) return { answers: [], feedback: [], estimates: [] };
  const harder = alias(tasks, 'harder');
  const easier = alias(tasks, 'easier');
  const list = await burdenTasks(tx, context.today);
  const { estimates } = await memberBurdens(tx, member.id, list);
  return {
    answers: (
      await tx
        .select({
          harder: namedBy(harder),
          easier: namedBy(easier),
          answeredAt: comparisons.answeredAt,
        })
        .from(comparisons)
        .innerJoin(harder, eq(harder.id, comparisons.harderTaskId))
        .innerJoin(easier, eq(easier.id, comparisons.easierTaskId))
        .where(eq(comparisons.memberId, member.id))
        .orderBy(asc(comparisons.answeredAt))
    ).map((answer) => ({
      harder: context.task(taskNameOf(answer.harder)),
      easier: context.task(taskNameOf(answer.easier)),
      answeredAt: context.when(answer.answeredAt, true),
    })),
    feedback: (
      await tx
        .select({
          task: namedBy(tasks),
          answer: feedback.answer,
          answeredAt: feedback.answeredAt,
        })
        .from(feedback)
        .innerJoin(completions, eq(completions.id, feedback.completionId))
        .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(eq(feedback.memberId, member.id))
        .orderBy(asc(feedback.answeredAt))
    ).map(({ task, answer, answeredAt }) => ({
      task: context.task(taskNameOf(task)),
      answer,
      answeredAt: context.when(answeredAt, true),
    })),
    estimates: list.map((task) => ({
      task: context.task(task),
      burden: estimates.get(task.id)?.burden ?? 1,
    })),
  };
}

/**
 * The activity log's entries by or about the member, up to when their membership ended (ADR-0012
 * §6, clarification). The one that they were removed says so without who did it: the log makes
 * power visible inside a household they are no longer in. What was set before the start is listed
 * whole for whoever started the household, and as far as it is about them for anyone else.
 */
async function activityOf(
  tx: Transaction,
  context: Household,
  { id, leftAt, unlinkedAt }: MemberRow,
) {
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
  const entries = rows.flatMap(({ at, actorId, subjectId, action, setBeforeStart, ...row }) => {
    if (leftAt && at > leftAt) return [];
    const task = taskNameLogged(row);
    const byMe = actorId === id;
    const before = Object.entries(setBeforeStart ?? {})
      .map(([what, ids]: [string, string[]]) => ({
        what,
        for: ids.filter((listed) => byMe || listed === id).map(context.person),
      }))
      .filter((set) => set.for.length > 0);
    if (!byMe && subjectId !== id && before.length === 0) return [];
    const toSomeone = !toNobody.has(action);
    const own = byMe && (!toSomeone || subjectId === id) && isSinceUnlinked(at, unlinkedAt);
    const entry = {
      action,
      at: context.when(at, own),
      // Nobody did what happened by the rule.
      ...(action === 'member.succeeded' || (action === 'member.removed' && subjectId === id)
        ? {}
        : { by: context.person(actorId) }),
      ...(toSomeone && { member: context.person(subjectId) }),
      ...(task && { task: context.task(task) }),
      ...(before.length > 0 && { setBeforeStart: before }),
    };
    return [{ at, own, entry }];
  });
  return byDay(context, entries);
}
