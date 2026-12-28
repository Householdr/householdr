import {
  absences,
  accounts,
  assignments,
  availabilityPatterns,
  awayPeriods,
  households,
  inHousehold,
  ledgerEntries,
  members,
  occurrences,
  passkeys,
  plans,
  tasks,
  temporaryShares,
  type Database,
  scheduleDate,
} from '@householdr/db';
import { idleQueue } from '@householdr/db/testing';
import type { HomePattern } from '@householdr/domain';
import { and, eq, sql } from 'drizzle-orm';
import { accountOf } from '../accounts/account';
import { patternColumns } from '../availability/stored-pattern';
import { completeOccurrence } from '../completions/complete-occurrence';
import { createHousehold } from '../households/create-household';
import type { TellingContext } from '../households/closing';
import type { InvitingContext } from '../households/invitations';
import { membership, type HouseholdContext } from '../households/membership';
import { addTask } from '../tasks/add-task';
import { settableClock } from '../testing';
import type { PlanContext } from './planning';

// A task's own name, or its template's slug for a copy that follows it (ADR-0016 §6).
const taskNameColumn = sql<string>`coalesce(${tasks.name}, ${tasks.template})`;

// A household to plan for, in the plans' tests (TEST-11): invented, as all test data (TEST-8).

let next = 0;

/**
 * A household founded by Robin, a head with two factors, with Alex, an adult with an account. Its
 * weeks start on Mondays in `timeZone`; it is past setup from the week of `started`, unless that
 * is null, having started now if `startedNow`.
 * The clock reads Thursday 8 October 2026, 10:00 in Brussels.
 */
export async function plannedHousehold(
  db: Database,
  {
    timeZone = 'Europe/Brussels',
    country = 'BE',
    started = '2026-10-12',
    startedNow = false,
  }: {
    timeZone?: string;
    country?: string;
    started?: string | null;
    startedNow?: boolean;
  } = {},
) {
  const account = async (name: string) => {
    const [row] = await db
      .insert(accounts)
      .values({ name, email: `${name}-${String(++next)}@example.org`, culture: 'en-BE' })
      .returning({ id: accounts.id });
    if (!row) throw new Error('No account');
    return row.id;
  };
  const robin = await account('robin');
  await db.insert(passkeys).values({
    userId: robin,
    publicKey: 'a-key',
    credentialID: `credential-${String(++next)}`,
    counter: 0,
    deviceType: 'singleDevice',
    backedUp: false,
  });
  const created = await createHousehold(
    {
      db,
      actor: { account: robin, twoFactor: true },
      account: await accountOf(db, robin),
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country,
      timeZone,
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const alex = await account('alex');
  await inHousehold(db, householdId, async (tx) => {
    await tx.insert(members).values({ householdId, name: 'Alex', role: 'adult', accountId: alex });
    // Both joined before the test's clock, so before any of its plans (ADR-0005 §4, clarification).
    await tx.update(members).set({ joinedAt: new Date('2026-10-01T00:00:00Z') });
    if (started) await tx.update(households).set({ firstPlanWeek: started, startedNow });
  });
  const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
  const as = async (
    accountId: string,
  ): Promise<HouseholdContext & InvitingContext & TellingContext> => {
    const member = await membership({ db, clock }, accountId, householdId);
    if (!member) throw new Error('Not a member');
    const counterKey = (kind: string, household: string) => `${kind} ${household}`;
    return { db, clock, queue: idleQueue, householdId, member, counterKey };
  };
  const head = await as(robin);
  const adult = await as(alex);
  const scheduler: PlanContext = {
    db,
    clock,
    householdId,
    member: 'scheduler',
  };
  const inIt = <T>(work: Parameters<typeof inHousehold<T>>[2]) =>
    inHousehold(db, householdId, work);
  return {
    householdId,
    clock,
    head,
    adult,
    scheduler,
    robin: head.member.id,
    alex: adult.member.id,
    inIt,
    /** Adds a task on a simple frequency, by Robin, and returns its id. */
    task: async (
      name: string,
      duration: number,
      frequency: string,
      start: string,
      onMiss = 'roll over',
    ) => {
      const result = await addTask(head, { name, duration, frequency, start, onMiss });
      if (!result.ok) throw new Error(`Not added: ${result.error}`);
      return result.taskId;
    },
    /**
     * Adds a "since last done" task, due `every` so long after it was last done, and from `start`
     * while it never was (ADR-0004 §8), and returns its id.
     */
    sinceLastDone: (
      name: string,
      duration: number,
      every: { count: number; unit: 'days' | 'weeks' | 'months' },
      start: string,
    ) =>
      inIt(async (tx) => {
        const [row] = await tx
          .insert(tasks)
          .values({
            householdId,
            name,
            duration,
            everyCount: every.count,
            everyUnit: every.unit,
            start,
            timing: 'flexible',
            onMiss: 'roll over',
          })
          .returning({ id: tasks.id });
        if (!row) throw new Error('No task');
        return row.id;
      }),
    /**
     * Adds a one-off task on `date`, flexible within its week or up to `deadline` (ADR-0004 §4), as
     * Alex added it, and returns its id.
     */
    oneOff: (
      name: string,
      duration: number,
      date: string,
      {
        deadline,
        onMiss = 'roll over',
      }: { deadline?: string; onMiss?: 'roll over' | 'lapse' } = {},
    ) =>
      inIt(async (tx) => {
        const [row] = await tx
          .insert(tasks)
          .values({
            householdId,
            name,
            duration,
            once: date,
            deadline,
            addedBy: adult.member.id,
            timing: 'flexible',
            onMiss,
          })
          .returning({ id: tasks.id });
        if (!row) throw new Error('No task');
        return row.id;
      }),
    /** Robin does all that is open in the plan of `week`, whoever has it. */
    doEverything: async (week: string) => {
      const open = await inIt((tx) =>
        tx
          .select({ occurrence: occurrences.id })
          .from(occurrences)
          .innerJoin(assignments, eq(assignments.occurrenceId, occurrences.id))
          .innerJoin(plans, eq(plans.id, assignments.planId))
          .where(and(eq(plans.weekStart, week), eq(occurrences.status, 'open'))),
      );
      for (const { occurrence } of open) {
        const result = await completeOccurrence(head, { occurrence });
        if (!result.ok) throw new Error(`Not done: ${result.error}`);
      }
    },
    /** Plans an absence for a member, both days included. */
    absent: (memberId: string, firstDay: string, lastDay: string) =>
      inIt((tx) => tx.insert(absences).values({ householdId, memberId, firstDay, lastDay })),
    /** Sets when a member is normally here, from `firstDay` to `lastDay` if given. */
    usually: (memberId: string, pattern: HomePattern, firstDay: string, lastDay?: string) =>
      inIt((tx) =>
        tx
          .insert(availabilityPatterns)
          .values({ householdId, memberId, ...patternColumns(pattern), firstDay, lastDay }),
      ),
    /** Marks the household away, both days included. */
    away: (firstDay: string, lastDay: string) =>
      inIt((tx) => tx.insert(awayPeriods).values({ householdId, firstDay, lastDay })),
    /** Sets a member's share, in percent. */
    share: (memberId: string, percent: number) =>
      inIt((tx) =>
        tx.update(members).set({ sharePercent: percent }).where(eq(members.id, memberId)),
      ),
    /** Corrects a member's balance by `change` points, as a head does (ADR-0002 §7). */
    correction: (memberId: string, change: number) =>
      inIt((tx) =>
        tx.insert(ledgerEntries).values({
          householdId,
          memberId,
          kind: 'correction',
          change,
          at: new Date(clock.now().epochMilliseconds),
          correctedBy: head.member.id,
          reason: 'agreed',
        }),
      ),
    /** Plans a temporary share for a member, both days included. */
    temporaryShare: (memberId: string, firstDay: string, lastDay: string, percent: number) =>
      inIt((tx) =>
        tx.insert(temporaryShares).values({ householdId, memberId, firstDay, lastDay, percent }),
      ),
    /** The plan of the week starting on `weekStart`, and its occurrences, as stored. */
    plan: (weekStart: string) =>
      inIt(async (tx) => {
        const [plan] = await tx.select().from(plans).where(eq(plans.weekStart, weekStart));
        if (!plan) return undefined;
        const rows = await tx
          .select({
            task: taskNameColumn,
            date: scheduleDate,
            occurrence: occurrences.id,
            status: occurrences.status,
            member: members.name,
            cost: assignments.cost,
            reason: assignments.reason,
            cause: assignments.unassignedCause,
            version: assignments.version,
          })
          .from(assignments)
          .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .leftJoin(members, eq(members.id, assignments.memberId))
          .where(eq(assignments.planId, plan.id))
          .orderBy(occurrences.date, taskNameColumn);
        return { ...plan, rows };
      }),
    /** Every occurrence of the household, as stored, by date and task. */
    occurrences: () =>
      inIt((tx) =>
        tx
          .select({
            id: occurrences.id,
            task: taskNameColumn,
            date: scheduleDate,
            status: occurrences.status,
            closedByPlan: occurrences.closedByPlan,
            windowEnd: occurrences.windowEnd,
          })
          .from(occurrences)
          .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
          .orderBy(occurrences.date, taskNameColumn),
      ),
  };
}

export type PlannedHousehold = Awaited<ReturnType<typeof plannedHousehold>>;

/**
 * Closes the households `opened` for a test once it is done, and forgets them: the jobs visit every
 * open household, so each later test in the file would wait for them all.
 */
export async function closeHouseholds(opened: PlannedHousehold[]) {
  for (const h of opened.splice(0)) {
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
  }
}
