import {
  announceChange,
  assignments,
  inHousehold,
  nextVersion,
  occurrences,
  plans,
  schedules,
  tasks,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import {
  allocate,
  goneDays,
  householdDate,
  occurrenceId,
  occurrences as occurrencesOf,
  oneOffOccurrence,
  planWeek,
  rebalanceRates,
  weekOccurrences,
  windowLeft,
  type PlannedOccurrence,
  type PlanTask,
  type PlanWeek,
  type Schedule,
  type Window,
} from '@householdr/domain';
import {
  and,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { householdBurdens } from '../burdens/household-burdens';
import { onlyMemberOf } from '../households/household-of-one';
import { notify } from '../notifications/notify';
import { closeDue } from './closing';
import { closedDatesOf, lastDoneOf } from '../tasks/last-done';
import { scheduleOf } from '../tasks/stored-schedule';
import { timingColumns, timingOf } from '../tasks/stored-task';
import { rulesByTask } from '../tasks/task-rules';
import { membersOf } from './allocation-members';
import { allocationTasks } from './allocation-tasks';
import { earlierLinks } from './earlier-links';
import {
  awayIn,
  awaySince,
  mayDraft,
  weekInput,
  type PlanContext,
  type Planning,
} from './planning';

type DraftPlanResult =
  | { ok: true; planned: true; planId: string }
  /** The household is away the whole week, which gets no plan (ADR-0005 §5). */
  | { ok: true; planned: false }
  /** Only heads draft, once signed in with two factors, besides the scheduler (ADR-0006 §2). */
  | { ok: false; error: 'not-allowed' }
  /** Not a day. */
  | { ok: false; error: 'invalid' }
  /**
   * The household has no plans for that week: it is in setup, or the week comes before its first
   * plan week (ADR-0007 §2).
   */
  | { ok: false; error: 'not-started' }
  /** The week's plan is published, and frozen (ADR-0006 §3). */
  | { ok: false; error: 'published' };

/**
 * Drafts the household's plan for the plan week of `week`, any of its days (ADR-0001 §7, ADR-0006
 * §2): the week's occurrences, with those still open from earlier weeks and the floating ones it
 * places, each given to a member or left unassigned for the heads. Those still open from earlier
 * weeks that it doesn't carry over, by their tasks' on-miss policy, it marks to close as missed when
 * its week begins, not before: until then they are their own week's work (ADR-0002 §2,
 * clarifications). The scheduler drafts a week once; a head drafting it again while it is a draft
 * replaces it. The heads are notified of a week's first draft only, but for a head who made it
 * (ADR-0014 §2, clarification). A week the household is away for entirely gets no plan (ADR-0005
 * §5); one drafted again once it has begun, such as the week a household started in, is planned
 * for the days left (ADR-0007 §3).
 */
export async function draftPlan(context: PlanContext, input: unknown): Promise<DraftPlanResult> {
  const parsed = v.safeParse(weekInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<DraftPlanResult> => {
    const { planning, actor } = await holdHousehold(tx, context);
    if (!mayDraft(actor)) return { ok: false, error: 'not-allowed' };
    const week = planWeek(parsed.output.week, planning.calendar);
    const { firstWeek } = planning;
    if (!firstWeek || Temporal.PlainDate.compare(week.start, firstWeek) < 0) {
      return { ok: false, error: 'not-started' };
    }
    const [existing] = await tx
      .select({ id: plans.id, status: plans.status })
      .from(plans)
      .where(eq(plans.weekStart, week.start.toString()));
    if (existing?.status === 'published') return { ok: false, error: 'published' };
    // Running twice changes nothing (CODE-19).
    if (existing && context.member === 'scheduler') {
      return { ok: true, planned: true, planId: existing.id };
    }
    // What heads moved in the draft they replace stays where they put it (ADR-0006 §2).
    const preAssigned = existing ? await headAssigned(tx, existing.id) : undefined;
    if (existing) await undoDraft(tx, existing.id);
    const now = context.clock.now();
    const planId = await draftWeek(tx, {
      householdId,
      planning,
      week,
      now,
      replacing: existing?.id,
      ...(preAssigned && { preAssigned }),
    });
    const by = actor === 'scheduler' ? undefined : actor.id;
    // Without a plan, one there was before is gone.
    if (planId !== undefined || existing) await announceChange(tx, 'draft', by);
    if (planId === undefined) return { ok: true, planned: false };
    // The heads hear of a week's draft once, when it is first made (ADR-0014 §2, clarification), but
    // for someone alone, who has nobody to check it for (ADR-0036 §3).
    if (!existing && (await onlyMemberOf(tx)) === undefined) {
      await notify(tx, householdId, now, by, {
        event: { kind: 'plan.drafted' },
        week: week.start,
      });
    }
    return { ok: true, planned: true, planId };
  });
}

/**
 * Drafts again, at `now`, the drafts of weeks not yet over, as the household now is: without a
 * member who just left (ADR-0005 §4, clarifications). Its caller holds the household's planning
 * lock, as drafting does.
 */
export async function redraftOpen(
  tx: Transaction,
  {
    householdId,
    planning,
    now,
  }: { householdId: string; planning: Planning; now: Temporal.Instant },
) {
  const today = householdDate(now, planning.calendar.timeZone);
  const drafts = await tx
    .select({ id: plans.id, weekStart: plans.weekStart })
    .from(plans)
    .where(and(eq(plans.status, 'draft'), gt(plans.weekEnd, today.toString())));
  for (const draft of drafts) {
    const week = planWeek(Temporal.PlainDate.from(draft.weekStart), planning.calendar);
    await undoDraft(tx, draft.id);
    await draftWeek(tx, { householdId, planning, week, now, replacing: draft.id });
  }
}

/**
 * Drafts again, at `now`, the draft of the week that starts on `from`, once a change of start day
 * gave that week another length (ADR-0006 §1, clarification): what heads moved stays where they put
 * it (§2). Its heads heard of it when it was first made. A draft of a later week goes, as it may no
 * longer be one. Its caller holds the household's planning lock. Returns whether it changed any.
 */
export async function redraftFrom(
  tx: Transaction,
  {
    householdId,
    planning,
    now,
    from,
  }: {
    householdId: string;
    planning: Planning;
    now: Temporal.Instant;
    from: Temporal.PlainDate;
  },
): Promise<boolean> {
  const drafts = await tx
    .select({ id: plans.id, weekStart: plans.weekStart })
    .from(plans)
    .where(and(eq(plans.status, 'draft'), gte(plans.weekStart, from.toString())))
    .orderBy(desc(plans.weekStart));
  for (const { id, weekStart } of drafts) {
    if (weekStart !== from.toString()) {
      await undoDraft(tx, id);
      await removeDraft(tx, id);
      continue;
    }
    const preAssigned = await headAssigned(tx, id);
    await undoDraft(tx, id);
    const week = planWeek(from, planning.calendar);
    await draftWeek(tx, { householdId, planning, week, now, replacing: id, preAssigned });
  }
  if (drafts.length > 0) await removeUnplanned(tx);
  return drafts.length > 0;
}

/**
 * Undoes what drafting plan `planId` did, so it can be drafted again: what it marked to close isn't
 * marked any more, what it skipped as away is gone, to be skipped again or planned, and its
 * assignments are gone. What it closed already, once its week began, stays closed. Those no plan
 * holds any more go once it is drafted.
 */
async function undoDraft(tx: Transaction, planId: string) {
  await tx
    .update(occurrences)
    .set({ closedByPlan: null })
    .where(
      and(eq(occurrences.closedByPlan, planId), inArray(occurrences.status, ['open', 'done'])),
    );
  await tx
    .delete(occurrences)
    .where(and(eq(occurrences.closedByPlan, planId), eq(occurrences.status, 'away')));
  await tx.delete(assignments).where(eq(assignments.planId, planId));
}

/**
 * The occurrences heads moved in draft `planId`, by their ids, `task@date`, with the members they
 * gave them to, or null for those they took away from everyone (ADR-0006 §2).
 */
async function headAssigned(tx: Transaction, planId: string) {
  const rows = await tx
    .select({ task: occurrences.taskId, date: scheduleDate, member: assignments.memberId })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .where(
      and(
        eq(assignments.planId, planId),
        or(
          eq(assignments.reason, 'assigned by head'),
          eq(assignments.unassignedCause, 'unassigned by head'),
        ),
      ),
    );
  return new Map(
    rows.map(({ task, date, member }) => [
      occurrenceId(task, Temporal.PlainDate.from(date)),
      member,
    ]),
  );
}

/**
 * Removes draft `planId` of a week the household turned out to be away for entirely (ADR-0005 §5).
 * What it closed as its week began, it closed for a week that now has no plan: those are open
 * again, for the next planned week to carry over or close, as anything open when a period away
 * starts follows its on-miss policy.
 */
async function removeDraft(tx: Transaction, planId: string) {
  await tx
    .update(occurrences)
    .set({ status: 'open', closedByPlan: null })
    .where(
      and(eq(occurrences.closedByPlan, planId), inArray(occurrences.status, ['missed', 'away'])),
    );
  await tx.delete(plans).where(eq(plans.id, planId));
}

/**
 * Removes the drafts of the weeks that have begun by `now`, once the household was away for what is
 * left of each (`removeDraft`). Its caller holds the household's planning lock, as drafting does.
 */
export async function removeBegunDrafts(
  tx: Transaction,
  { planning, now }: { planning: Planning; now: Temporal.Instant },
) {
  const today = householdDate(now, planning.calendar.timeZone);
  const begun = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(and(eq(plans.status, 'draft'), lte(plans.weekStart, today.toString())));
  for (const { id } of begun) {
    await undoDraft(tx, id);
    await removeDraft(tx, id);
  }
  await removeUnplanned(tx);
}

/** What drafting a week takes. */
interface Draft {
  householdId: string;
  planning: Planning;
  week: PlanWeek;
  /** When it is drafted. */
  now: Temporal.Instant;
  /** The draft of the week being drafted again, if any. */
  replacing: string | undefined;
  /**
   * Members by occurrence id, `task@date`, as heads moved them in the draft it replaces; null for
   * nobody.
   */
  preAssigned?: ReadonlyMap<string, string | null>;
}

/**
 * Gathers the week's tasks, members and occurrences, runs the domain over them, and stores the
 * plan; or, for a week the household is away for entirely, removes any draft of it. Returns the
 * plan's id, if it has one. A week drafted once it has begun, as when a household starts now, is
 * planned for the time left: the days already gone count as days away, and what closed earlier today
 * is left out (ADR-0007 §3).
 */
export async function draftWeek(tx: Transaction, draft: Draft): Promise<string | undefined> {
  const { householdId, planning, week } = draft;
  const { calendar } = planning;
  const today = householdDate(draft.now, calendar.timeZone);
  // What earlier weeks close by now isn't in the pool any more.
  await closeDue(tx, draft.now, calendar.timeZone);
  const only = await onlyMemberOf(tx);
  const away = await awayIn(tx, week, only);
  const household = await tasksOf(tx, calendar.timeZone);
  const earlier = await earlierOccurrences(tx, week, calendar.timeZone);
  const weekResult = weekOccurrences({
    week: week.start,
    calendar,
    tasks: household.map(({ task }) => task),
    open: earlier.open,
    placedEarlier: earlier.placed,
    done: await doneAhead(tx, week, calendar.timeZone),
    ...(earlier.plannedUntil && { plannedUntil: earlier.plannedUntil }),
    // Days away since a "since last done" clock started don't count towards it (§8): those periods
    // too, which end before the week and change nothing else about it.
    away: await awaySince(tx, clocksFrom(household) ?? week.start, week, only),
    now: draft.now,
  });
  if (!weekResult.planned) {
    if (draft.replacing) await removeDraft(tx, draft.replacing);
    await removeUnplanned(tx);
    return undefined;
  }
  // Shares and availability count over the days at home still to come (ADR-0005 §5, ADR-0007 §3).
  const inPlan = weekResult.occurrences.map(({ task }) => task);
  const people = await membersOf(
    tx,
    planning,
    week,
    [...away, ...goneDays(week, today)],
    inPlan,
    only,
  );
  const rules = await rulesByTask(tx, only);
  const burdenOf = await householdBurdens(tx, today);
  // What a head took away from everyone stays so, whatever it is linked to, but for someone alone,
  // who has everything (ADR-0006 §2, clarification, ADR-0036 §2).
  const isLeft = ({ id }: PlannedOccurrence) =>
    only === undefined && draft.preAssigned?.get(id) === null;
  const toAllocate = weekResult.occurrences.filter((o) => !isLeft(o));
  const allocation = allocate({
    week: week.start,
    calendar,
    rebalanceRate: rebalanceRates[planning.rebalance],
    members: people,
    // A change to a burden counts from the next draft (ADR-0003 §4).
    tasks: allocationTasks(
      household.map(({ task }) => task),
      people,
      rules,
      burdenOf,
    ),
    // Who can do one goes by what is left of its window (ADR-0007 §3, clarification), or of its own
    // days in it (ADR-0038 §2).
    occurrences: toAllocate.map((o) => ({
      ...o,
      window: windowLeft(o.days ?? o.window, draft.now, calendar) ?? o.window,
    })),
    // Those still in the week, for members who are still in the allocation.
    preAssigned: new Map(
      [...(draft.preAssigned ?? [])].flatMap(([occurrence, member]) =>
        member !== null &&
        weekResult.occurrences.some((o) => o.id === occurrence) &&
        people.some((person) => person.id === member)
          ? [[occurrence, member] as const]
          : [],
      ),
    ),
    // The occurrences of earlier weeks that links are worked out over too, and who a link from one
    // assigned last week goes to: the same member (ADR-0001 §7).
    ...(await earlierLinks(tx, week.start, calendar.timeZone, rules, weekResult.occurrences)),
  });

  const planId = await storePlan(tx, draft);
  const ids = new Map(earlier.rows);
  const tasksById = new Map(household.map((t) => [t.task.id, t]));
  const { neverPlanned } = weekResult;
  const fresh = [...weekResult.occurrences, ...neverPlanned].filter((o) => !ids.has(o.id));
  for (const [id, row] of await storeOccurrences(tx, householdId, fresh, (o) =>
    ownWindow(o, tasksById.get(o.task), planning),
  )) {
    ids.set(id, row);
  }
  const rowOf = (id: string) => {
    const row = ids.get(id);
    if (row === undefined) throw new Error(`No occurrence ${id} was stored.`);
    return row;
  };
  const windows = new Map(weekResult.occurrences.map((o) => [o.id, o.window]));
  const windowOf = (id: string) => {
    const window = windows.get(id);
    if (!window) throw new Error(`No window for ${id}.`);
    return {
      windowStart: new Date(window.start.epochMilliseconds),
      windowEnd: new Date(window.end.epochMilliseconds),
    };
  };
  const rows = [
    ...allocation.assignments.map((a) => ({
      occurrenceId: rowOf(a.occurrence),
      ...windowOf(a.occurrence),
      memberId: a.member,
      cost: a.cost,
      reason: a.reason,
    })),
    ...allocation.unassigned.map((u) => ({
      occurrenceId: rowOf(u.occurrence),
      ...windowOf(u.occurrence),
      unassignedCause: u.cause,
    })),
    ...weekResult.occurrences.filter(isLeft).map((o) => ({
      occurrenceId: rowOf(o.id),
      ...windowOf(o.id),
      unassignedCause: 'unassigned by head' as const,
    })),
  ];
  if (rows.length > 0) {
    await tx.insert(assignments).values(rows.map((row) => ({ householdId, planId, ...row })));
  }
  // What the week doesn't carry over closes as missed when it begins, if nobody did it by then
  // (ADR-0002 §2, clarifications): now, for a week begun already. An occurrence whose whole window
  // falls while the household is away is skipped (ADR-0005 §5).
  await storeSkipped(tx, householdId, planId, weekResult.skipped);
  const missed = [...weekResult.missed, ...neverPlanned.map(({ id }) => id)].map(rowOf);
  if (missed.length > 0) {
    await tx
      .update(occurrences)
      .set({ closedByPlan: planId })
      .where(inArray(occurrences.id, missed));
    await closeDue(tx, draft.now, calendar.timeZone);
  }
  await removeUnplanned(tx);
  return planId;
}

/** The plan's row: drafted now, as a new one or the same one again. */
async function storePlan(tx: Transaction, draft: Draft) {
  const { week } = draft;
  const draftedAt = new Date(draft.now.epochMilliseconds);
  const values = {
    weekStart: week.start.toString(),
    weekEnd: week.end.toString(),
    draftedAt,
    awayChanged: false,
  };
  if (draft.replacing) {
    await tx
      .update(plans)
      .set({ ...values, version: nextVersion(plans) })
      .where(eq(plans.id, draft.replacing));
    return draft.replacing;
  }
  const [plan] = await tx
    .insert(plans)
    .values({ householdId: draft.householdId, ...values, status: 'draft' })
    .returning({ id: plans.id });
  if (!plan) throw new Error('No plan was written.');
  return plan.id;
}

/**
 * Stores the week's new occurrences by their task and date, each with its own window, keeping the
 * row of one an earlier draft of the week stored. Returns their rows' ids by occurrence id.
 */
async function storeOccurrences(
  tx: Transaction,
  householdId: string,
  list: readonly PlannedOccurrence[],
  ownWindowOf: (o: PlannedOccurrence) => Window,
) {
  if (list.length === 0) return new Map<string, string>();
  const rows = await tx
    .insert(occurrences)
    .values(
      list.map((o) => {
        const window = ownWindowOf(o);
        return {
          householdId,
          taskId: o.task,
          date: o.date.toString(),
          windowStart: new Date(window.start.epochMilliseconds),
          windowEnd: new Date(window.end.epochMilliseconds),
        };
      }),
    )
    .onConflictDoUpdate({
      target: [occurrences.householdId, occurrences.taskId, occurrences.date],
      // One an earlier week skipped as away is open again, once its one-off task got a later deadline
      // (ADR-0005 §5, clarification).
      set: {
        windowStart: sql`excluded.window_start`,
        windowEnd: sql`excluded.window_end`,
        status: 'open',
        // One a later draft closes as its week begins still is: the household is back early.
        closedByPlan: sql`case when ${occurrences.status} = 'open' then ${occurrences.closedByPlan} end`,
      },
      // One a closed earlier plan holds stays as it is.
      setWhere: inArray(occurrences.status, ['open', 'away']),
    })
    .returning({ id: occurrences.id, taskId: occurrences.taskId, date: scheduleDate });
  if (rows.length !== list.length) throw new Error('An occurrence of this week is closed already.');
  return new Map(
    rows.map((row) => [occurrenceId(row.taskId, Temporal.PlainDate.from(row.date)), row.id]),
  );
}

/**
 * Stores the occurrences `skipped` as away: closed by plan `planId`, with their own windows, so no
 * later week carries them (ADR-0005 §5).
 */
async function storeSkipped(
  tx: Transaction,
  householdId: string,
  planId: string,
  skipped: readonly PlannedOccurrence[],
) {
  if (skipped.length === 0) return;
  const rows = skipped.map(({ task, date, window }) => ({
    householdId,
    taskId: task,
    date: date.toString(),
    windowStart: new Date(window.start.epochMilliseconds),
    windowEnd: new Date(window.end.epochMilliseconds),
    status: 'away' as const,
    closedByPlan: planId,
  }));
  // One a closed plan holds already, done ahead, say, stays as it is.
  await tx.insert(occurrences).values(rows).onConflictDoNothing();
}

/** Removes the open occurrences no plan holds or closes: those only a replaced draft had. */
export async function removeUnplanned(tx: Transaction) {
  await tx
    .delete(occurrences)
    .where(
      and(
        eq(occurrences.status, 'open'),
        isNull(occurrences.closedByPlan),
        notExists(
          tx
            .select({ id: assignments.id })
            .from(assignments)
            .where(eq(assignments.occurrenceId, occurrences.id)),
        ),
      ),
    );
}

/** A task as planning sees it, with its schedule if it has one. */
interface HouseholdTask {
  task: PlanTask;
  schedule?: Schedule;
}

/**
 * The household's tasks, each with its timing and on-miss policy (ADR-0004): on its schedule;
 * "since last done", with the day in `timeZone` it was last done on, if ever (§8); or one-off, on
 * its date and up to its deadline, if it has one (§4).
 */
export async function tasksOf(tx: Transaction, timeZone: string): Promise<HouseholdTask[]> {
  const rows = await tx
    .select({
      id: tasks.id,
      duration: tasks.duration,
      ...timingColumns,
      onMiss: tasks.onMiss,
      everyCount: tasks.everyCount,
      everyUnit: tasks.everyUnit,
      start: tasks.start,
      once: tasks.once,
      deadline: tasks.deadline,
      rules: schedules.rules,
      extraDates: schedules.extraDates,
      exceptionDates: schedules.exceptionDates,
    })
    .from(tasks)
    .leftJoin(schedules, eq(schedules.id, tasks.scheduleId))
    // A removed task is never planned again (ADR-0001 §1, clarification), nor a one-off that is done or
    // closed as missed, whatever its date is since (ADR-0002 §4, ADR-0006 §3, clarifications).
    .where(
      and(
        eq(tasks.removed, false),
        or(
          isNull(tasks.once),
          notExists(
            tx
              .select({ id: occurrences.id })
              .from(occurrences)
              .where(
                and(
                  eq(occurrences.taskId, tasks.id),
                  inArray(occurrences.status, ['done', 'missed']),
                ),
              ),
          ),
        ),
      ),
    );
  const lastDone = await lastDoneOf(tx, timeZone);
  const closed = await closedDatesOf(tx);
  return rows.map(({ id, duration, onMiss, everyCount, everyUnit, start, ...stored }) => {
    const { once, deadline, rules, extraDates, exceptionDates } = stored;
    if (once !== null) {
      const recurrence = {
        kind: 'oneOff' as const,
        date: Temporal.PlainDate.from(once),
        ...(deadline !== null && { deadline: Temporal.PlainDate.from(deadline) }),
      };
      return { task: { id, duration, onMiss, recurrence } };
    }
    if (rules && extraDates && exceptionDates) {
      const schedule = scheduleOf({ rules, extraDates, exceptionDates });
      return {
        task: {
          id,
          duration,
          onMiss,
          recurrence: { kind: 'schedule', schedule, timing: timingOf(id, stored) },
        },
        schedule,
      };
    }
    if (everyCount === null || everyUnit === null || start === null) {
      throw new Error(`Task ${id} has neither a schedule nor an interval.`);
    }
    const done = lastDone.get(id);
    return {
      task: {
        id,
        duration,
        onMiss,
        recurrence: {
          kind: 'sinceLastDone',
          every: { count: everyCount, unit: everyUnit },
          start: Temporal.PlainDate.from(start),
          ...(done && { lastDone: done }),
          closed: closed.get(id) ?? new Set(),
        },
      },
    };
  });
}

/** The earliest day a "since last done" clock counts from: a last completion or a start. */
function clocksFrom(household: readonly HouseholdTask[]) {
  let earliest: Temporal.PlainDate | undefined;
  for (const { task } of household) {
    const r = task.recurrence;
    if (r.kind !== 'sinceLastDone') continue;
    const from = r.lastDone ?? r.start;
    if (!earliest || Temporal.PlainDate.compare(from, earliest) < 0) earliest = from;
  }
  return earliest;
}

/**
 * The occurrences of `week`, or that float into it, that are done already, by id: done ahead, they
 * are no work of it (ADR-0002 §4).
 */
async function doneAhead(tx: Transaction, week: PlanWeek, timeZone: string) {
  const start = week.start.toZonedDateTime({ timeZone });
  const rows = await tx
    .select({ taskId: occurrences.taskId, date: scheduleDate })
    .from(occurrences)
    .where(
      and(
        eq(occurrences.status, 'done'),
        // Extra work has none, and is no occurrence of any week (ADR-0002 §4).
        isNotNull(occurrences.date),
        or(
          gte(occurrences.date, week.start.toString()),
          gt(occurrences.windowEnd, new Date(start.epochMilliseconds)),
        ),
      ),
    );
  return new Set(
    rows.map(({ taskId, date }) => occurrenceId(taskId, Temporal.PlainDate.from(date))),
  );
}

/**
 * The occurrences of earlier plan weeks that matter to this one: those still open, which go back
 * into its pool with their own windows (ADR-0002 §2), unless their task was removed (ADR-0001 §1,
 * clarification), and the floating ones placed or closed already, by id (ADR-0004 §4). Those of more
 * than a year before the last planned week ended no longer float. With them, the day after that week.
 */
async function earlierOccurrences(tx: Transaction, week: PlanWeek, timeZone: string) {
  const [last] = await tx
    .select({ weekEnd: plans.weekEnd })
    .from(plans)
    .where(lt(plans.weekStart, week.start.toString()))
    .orderBy(desc(plans.weekStart))
    .limit(1);
  const plannedUntil = last && Temporal.PlainDate.from(last.weekEnd);
  const inEarlierPlans = inArray(
    occurrences.id,
    tx
      .select({ id: assignments.occurrenceId })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .where(lt(plans.weekStart, week.start.toString())),
  );
  const open = await tx
    .select({
      id: occurrences.id,
      taskId: occurrences.taskId,
      date: scheduleDate,
      windowStart: occurrences.windowStart,
      windowEnd: occurrences.windowEnd,
    })
    .from(occurrences)
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        eq(occurrences.status, 'open'),
        eq(tasks.removed, false),
        // A one-off that got another day since is planned on that (ADR-0006 §3, clarification).
        or(isNull(tasks.once), eq(tasks.once, occurrences.date)),
        inEarlierPlans,
      ),
    );
  const placed = await tx
    .select({ taskId: occurrences.taskId, date: scheduleDate })
    .from(occurrences)
    .where(
      and(
        or(inEarlierPlans, inArray(occurrences.status, ['done', 'missed'])),
        gte(occurrences.date, (plannedUntil ?? week.start).subtract({ years: 1 }).toString()),
      ),
    );
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const idOf = (row: { taskId: string; date: string }) =>
    occurrenceId(row.taskId, Temporal.PlainDate.from(row.date));
  return {
    plannedUntil,
    open: open.map((row): PlannedOccurrence => ({
      id: idOf(row),
      task: row.taskId,
      date: Temporal.PlainDate.from(row.date),
      window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
    })),
    /** The rows of the open ones, by occurrence id. */
    rows: new Map(open.map((row) => [idOf(row), row.id])),
    placed: new Set(placed.map(idOf)),
  };
}

/**
 * A new occurrence's own window, as `occurrences` gives it: for a floating one, the weeks it may
 * float over, not the part of them in this week; for a one-off, its week or up to its deadline
 * (ADR-0004 §4). Any other is due this week, with its own window.
 */
function ownWindow(o: PlannedOccurrence, task: HouseholdTask | undefined, planning: Planning) {
  if (!task) throw new Error(`No task ${o.task}.`);
  const { recurrence } = task.task;
  if (recurrence.kind === 'oneOff') {
    return oneOffOccurrence(recurrence.date, recurrence.deadline, planning.calendar).window;
  }
  if (recurrence.kind !== 'schedule' || recurrence.timing.kind !== 'floating') return o.window;
  const [own] = occurrencesOf(
    recurrence.schedule,
    recurrence.timing,
    o.date,
    o.date,
    planning.calendar,
  );
  if (!own) throw new Error(`Task ${o.task} has no occurrence on ${o.date.toString()}.`);
  return own.window;
}
