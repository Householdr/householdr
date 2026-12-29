import {
  announceChange,
  assignments,
  completions,
  nextVersion,
  occurrences,
  plans,
  tasks,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import {
  allocate,
  goneDays,
  householdDate,
  occurrenceId,
  planWeek,
  rebalanceRates,
  windowLeft,
  windowToReallocate,
  type Absence,
  type Availability,
  type AllocationMember,
  type PlannedOccurrence,
  type PlanWeek,
  type UnassignedCause,
  type Window,
} from '@householdr/domain';
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { householdBurdens } from '../burdens/household-burdens';
import { onlyMemberOf } from '../households/household-of-one';
import { balancesOf } from '../ledger/balances';
import { notifyPlanChanged } from '../notifications/notify';
import { settleQuietMoves } from '../notifications/reminders';
import { rulesByTask } from '../tasks/task-rules';
import { isWorkOf } from './allocate-into';
import { allocationTasks } from './allocation-tasks';
import { closeOffersOf } from './close-offers';
import { earlierLinks } from './earlier-links';
import { fairPortions } from './fair-portions';
import { linkPartners } from './link-partners';
import { ownDaysIn } from './own-days';
import { awayIn, type Planning } from './planning';
import { hadTwiceOf } from './rotation';

// Re-allocation after publishing (ADR-0006 §3): the normal allocator on some occurrences of a
// published plan only, with the week's current loads as its starting point.

/** When re-allocating happens, and in which household. */
interface Moment {
  planning: Planning;
  now: Temporal.Instant;
}

/**
 * Whom re-allocating tells that their plan changed: whoever gets an occurrence, but `actor`, whose
 * action it was (ADR-0014 §2, clarification).
 */
export interface Telling {
  householdId: string;
  actor: string;
}

/** A published plan, as re-allocating reads it. */
interface Plan {
  id: string;
  weekStart: string;
  weekEnd: string;
  draftedAt: Date;
}

const planColumns = {
  id: plans.id,
  weekStart: plans.weekStart,
  weekEnd: plans.weekEnd,
  draftedAt: plans.draftedAt,
};

/**
 * Re-allocates member `memberId`'s open occurrences in this plan week's published plan that they
 * can no longer do at `now`, once their "I can't today" is stored (ADR-0005 §3, with its
 * clarification): those with no part of what is left of their window, or of their own days in it
 * (ADR-0038 §2), in which they are available.
 * Each goes to one of the others available during what is left of it, by the allocator's usual
 * rule, counting what everyone has in the plan already, with the reason "re-allocated: member
 * unavailable" (ADR-0001 §7), and whoever gets one is told their plan changed (ADR-0014 §2,
 * clarification). Those nobody else can do stay theirs and follow their on-miss policy, as does one
 * whose window has passed. Nothing else in the plan changes: it stays frozen.
 */
export async function reallocateUnavailable(
  tx: Transaction,
  moment: Moment,
  memberId: string,
  telling: Telling,
) {
  const { calendar } = moment.planning;
  const week = planWeek(householdDate(moment.now, calendar.timeZone), calendar);
  const [plan] = await tx
    .select(planColumns)
    .from(plans)
    .where(and(eq(plans.weekStart, week.start.toString()), eq(plans.status, 'published')));
  if (!plan) return;
  const rule: Rule = {
    left: (window, availability) =>
      availability && windowToReallocate(availability, window, moment.now, calendar),
    nobody: 'stays',
  };
  const given = await reallocateIn(tx, moment, plan, memberId, rule, telling);
  if (given.size > 0) await announceChange(tx, 'plan', telling.actor);
}

/**
 * Re-allocates every open occurrence of member `memberId`, who left at `now`, in the published
 * plans of weeks not yet over (ADR-0005 §4, clarifications): each from what is left of its window,
 * as for "I can't today". One nobody else can do, or whose window has passed, is left unassigned,
 * charging nobody (ADR-0001 §7, clarification). Its receivers are told only with `telling`.
 */
export async function reallocateLeaver(
  tx: Transaction,
  moment: Moment,
  memberId: string,
  telling: Telling | undefined,
) {
  const { timeZone } = moment.planning.calendar;
  const today = householdDate(moment.now, timeZone);
  const published = await tx
    .select(planColumns)
    .from(plans)
    .where(and(eq(plans.status, 'published'), gt(plans.weekEnd, today.toString())))
    // This week's first: next week's follows who its linked occurrences went to.
    .orderBy(asc(plans.weekStart));
  let given: ReadonlySet<string> = new Set();
  for (const plan of published) {
    const rule: Rule = {
      left: (window) => windowLeft(window, moment.now, moment.planning.calendar) ?? null,
      nobody: 'unassigned',
      givenBefore: given,
    };
    given = await reallocateIn(tx, moment, plan, memberId, rule, telling);
  }
  if (!telling && (await onlyMemberOf(tx)) !== undefined) {
    const theirs = published.map(({ id }) => id);
    await keepQuiet(tx, moment.now, today, theirs);
  }
}

/**
 * What nobody has in published plans `plansOf`, as it becomes the only member's
 * (ADR-0036 §2), is like any work that changes hands without notice (ADR-0014 §2, clarification): no
 * reminder comes at that moment, and no e-mail lists it that day.
 */
async function keepQuiet(
  tx: Transaction,
  now: Temporal.Instant,
  today: Temporal.PlainDate,
  plansOf: string[],
) {
  const quiet = await tx
    .update(assignments)
    .set({ unlistedOn: today.toString() })
    .where(and(inArray(assignments.planId, plansOf), isNull(assignments.memberId)))
    .returning({ id: assignments.id });
  await settleQuietMoves(
    tx,
    now,
    quiet.map(({ id }) => id),
  );
}

/** What re-allocating takes from a member, and what becomes of what nobody else can take. */
interface Rule {
  /**
   * What is left of an open occurrence's `window`, or of its own days (ADR-0038 §2), to
   * re-allocate, given the member's availability in its week if the plan includes them: none to
   * keep it theirs, null to leave it unassigned.
   */
  left: (window: Window, availability: Availability | undefined) => Window | null | undefined;
  nobody: 'stays' | 'unassigned';
  /** What it just gave to others in the plan of the week before: a link from one of these counts. */
  givenBefore?: ReadonlySet<string>;
}

/**
 * Runs the allocator on member `memberId`'s open occurrences in published plan `plan` that `rule`
 * takes from them, among the others, with the members' loads in the plan as its starting point,
 * and tells whoever gets one if `telling` says so. If not, no reminder comes at that moment either,
 * and no e-mail lists it that day. Two occurrences a same-person link pairs go to one member when
 * both are taken. When only one is, it goes to whoever has or did the other in this plan, if they
 * can take it, and otherwise on its own (ADR-0001 §7, clarification). Offers of what
 * it takes from them that wait for an answer close (ADR-0002 §5, clarification). Gives the occurrences
 * that went to someone.
 */
async function reallocateIn(
  tx: Transaction,
  { planning, now }: Moment,
  plan: Plan,
  memberId: string,
  rule: Rule,
  telling: Telling | undefined,
): Promise<ReadonlySet<string>> {
  const { calendar } = planning;
  const { timeZone } = calendar;
  const rows = await tx
    .select({
      id: assignments.id,
      memberId: assignments.memberId,
      cost: assignments.cost,
      windowStart: assignments.windowStart,
      windowEnd: assignments.windowEnd,
      occurrenceId: occurrences.id,
      taskId: occurrences.taskId,
      date: scheduleDate,
      status: occurrences.status,
      duration: tasks.duration,
      /** The plan of the week it was done in, if it is. */
      doneIn: completions.planId,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .leftJoin(completions, eq(completions.occurrenceId, occurrences.id))
    .where(eq(assignments.planId, plan.id));

  // The members as the plan was made for, from its draft (ADR-0002 §1, clarification), with what
  // came up since: this "I can't today", or leaving.
  const week = {
    start: Temporal.PlainDate.from(plan.weekStart),
    end: Temporal.PlainDate.from(plan.weekEnd),
  };
  const draftedOn = householdDate(
    Temporal.Instant.fromEpochMilliseconds(plan.draftedAt.getTime()),
    timeZone,
  );
  // Whoever is left may be alone by now (ADR-0036 §2).
  const only = await onlyMemberOf(tx);
  const away = [...(await awayIn(tx, week, only)), ...goneDays(week, draftedOn)];
  const people = await membersOf(tx, planning, week, away, {
    draftedAt: plan.draftedAt,
    only,
    inPlan: rows.filter(isWorkOf(plan.id)).map(({ taskId }) => taskId),
  });
  const availability = people.find((member) => member.id === memberId)?.availability;

  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const daysOf = await ownDaysIn(tx, week, timeZone);
  const unassign: { id: string; cause: UnassignedCause }[] = [];
  const planned = rows.map((row) => {
    const date = Temporal.PlainDate.from(row.date);
    const occurrence: PlannedOccurrence = {
      id: occurrenceId(row.taskId, date),
      task: row.taskId,
      date,
      window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
    };
    return { row, occurrence };
  });
  const affected = planned.flatMap(({ row, occurrence }) => {
    if (row.memberId !== memberId || row.status !== 'open') return [];
    const left = rule.left(daysOf(occurrence) ?? occurrence.window, availability);
    if (left === null) unassign.push({ id: row.id, cause: 'nobody eligible' });
    if (!left) return [];
    return [{ row, occurrence: { ...occurrence, window: left } }];
  });
  if (affected.length === 0 && unassign.length === 0) return new Set();

  const loads = new Map<string, number>();
  // What was done before the plan's week, such as ahead, is no work of it (ADR-0002 §2, §4).
  for (const row of rows.filter(isWorkOf(plan.id))) {
    if (row.memberId !== null && row.cost !== null) {
      loads.set(row.memberId, (loads.get(row.memberId) ?? 0) + row.cost);
    }
  }
  const others = people
    .filter((member) => member.id !== memberId)
    .map((member) => ({ ...member, load: loads.get(member.id) ?? 0 }));
  const durations = new Map(affected.map(({ row }) => [row.taskId, row.duration]));
  const burdenOf = await householdBurdens(tx, householdDate(now, timeZone));
  const rules = await rulesByTask(tx, only);
  const wholePlan = planned.map(({ occurrence }) => occurrence);
  const toAllocate = affected.map(({ occurrence }) => occurrence);
  const earlier = await earlierLinks(
    tx,
    week.start,
    timeZone,
    rules,
    wholePlan,
    (id) => rule.givenBefore?.has(id) ?? false,
  );
  const allocation = allocate({
    week: week.start,
    calendar,
    rebalanceRate: rebalanceRates[planning.rebalance],
    members: others,
    // As when drafting, by the rules heads have set now: the plan doesn't keep those it was drafted
    // by, and nobody is given a task that isn't for them any more.
    tasks: allocationTasks(
      Array.from(durations, ([id, duration]) => ({ id, duration })),
      others,
      rules,
      burdenOf,
    ),
    occurrences: toAllocate,
    preAssigned: new Map(),
    ...earlier,
    partners: await linkPartners(
      tx,
      rules,
      planned.map(({ row, occurrence }) => ({
        stored: row.occurrenceId,
        id: occurrence.id,
        memberId: row.memberId,
      })),
      new Set(toAllocate.map(({ id }) => id)),
      earlier.pairedAmong,
    ),
  });
  const rowOf = new Map(affected.map(({ row, occurrence }) => [occurrence.id, row.id]));
  const idOf = (occurrence: string) => {
    const id = rowOf.get(occurrence);
    if (id === undefined) throw new Error(`No assignment of ${occurrence}.`);
    return id;
  };
  for (const given of allocation.assignments) {
    await tx
      .update(assignments)
      .set({
        memberId: given.member,
        cost: given.cost,
        reason: 're-allocated: member unavailable',
        // Work that changes hands without notice isn't e-mailed that day (ADR-0014 §2).
        unlistedOn: telling ? null : householdDate(now, timeZone).toString(),
        version: nextVersion(assignments),
      })
      .where(eq(assignments.id, idOf(given.occurrence)));
  }
  if (telling) {
    await notifyPlanChanged(tx, telling.householdId, now, telling.actor, {
      week: week.start,
      changes: allocation.assignments.map((given) => ({
        member: given.member,
        assignment: idOf(given.occurrence),
      })),
    });
  } else {
    const moved = allocation.assignments.map(({ occurrence }) => idOf(occurrence));
    await settleQuietMoves(tx, now, moved);
  }
  if (rule.nobody === 'unassigned') {
    for (const { occurrence, cause } of allocation.unassigned) {
      unassign.push({ id: idOf(occurrence), cause });
    }
  }
  for (const { id, cause } of unassign) {
    await tx
      .update(assignments)
      .set({
        memberId: null,
        cost: null,
        reason: null,
        unassignedCause: cause,
        unlistedOn: null,
        version: nextVersion(assignments),
      })
      .where(eq(assignments.id, id));
  }
  await closeOffersOf(tx, now, [
    ...allocation.assignments.map(({ occurrence }) => idOf(occurrence)),
    ...unassign.map(({ id }) => id),
  ]);
  return new Set(allocation.assignments.map(({ occurrence }) => occurrence));
}

/**
 * The members as the allocator sees them in plan week `week`, as drafting does (ADR-0001 §6–§7):
 * their fair portion as it now stands, which one who joined after the plan was drafted at
 * `draftedAt` has none of (ADR-0002 §1, clarification); a child's birth date; their balance as the
 * draft caught up on it, settled up to the week before last (ADR-0002 §3, clarification); and which
 * of the tasks `inPlan`, one for each occurrence that is work of the week, they had the last two times
 * (ADR-0040 §1).
 * Their loads are the caller's.
 */
async function membersOf(
  tx: Transaction,
  planning: Planning,
  week: PlanWeek,
  away: readonly Absence[],
  {
    draftedAt,
    only,
    inPlan,
  }: { draftedAt: Date; only: string | undefined; inPlan: readonly string[] },
): Promise<AllocationMember[]> {
  const portions = await fairPortions(tx, planning.calendar, week, away, { draftedAt, only });
  const lastWeekStart = planWeek(week.start.subtract({ days: 1 }), planning.calendar).start;
  const balances = await balancesOf(tx, { before: lastWeekStart });
  const hadTwice = await hadTwiceOf(tx, week, inPlan);
  return portions.map(({ id, birthDate, availability, fairFraction }) => ({
    id,
    fairFraction,
    availability,
    ...(birthDate === undefined ? {} : { birthDate }),
    balance: balances.get(id) ?? 0,
    load: 0,
    hadTwice: hadTwice(id),
  }));
}
