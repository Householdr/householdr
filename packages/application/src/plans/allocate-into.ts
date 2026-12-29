import {
  announceChange,
  assignments,
  completions,
  nextVersion,
  occurrences,
  plans,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import {
  allocate,
  clip,
  goneDays,
  householdDate,
  occurrenceId,
  rebalanceRates,
  windowLeft,
  type PlannedOccurrence,
} from '@householdr/domain';
import { eq } from 'drizzle-orm';
import { householdBurdens } from '../burdens/household-burdens';
import { onlyMemberOf } from '../households/household-of-one';
import type { PlanChange } from '../notifications/notify';
import { rulesByTask } from '../tasks/task-rules';
import { membersOf } from './allocation-members';
import { allocationTasks } from './allocation-tasks';
import { earlierLinks } from './earlier-links';
import { linkPartners } from './link-partners';
import { awayIn, type Planning } from './planning';

/** A plan of the household, as allocating into it needs it. */
interface Plan {
  id: string;
  weekStart: string;
  weekEnd: string;
  status: 'draft' | 'published';
}

/**
 * Allocates `occurrence`, of the task `task`, into `plan` on its own, at `now` (ADR-0006 §3): the
 * normal allocator on that occurrence only, with the members' loads in the plan as its starting
 * point, so no assignment already made changes. It goes by the task's rules and each member's
 * burden, and by who has or did what it is linked to, as re-allocating does (ADR-0001 §7,
 * clarification); what the plan carried over but was done before its week is no work of it (ADR-0002
 * §2, clarification). The occurrence is stored with its own window, unless another plan holds it
 * already; the plan has the part of that in its week. A draft that changes moves on to a new
 * version, so a head publishes it as it is now (ADR-0019 §5). Gives the change for the member it
 * goes to, if any: in a published plan, its caller tells them (ADR-0014 §2, clarification).
 */
export async function allocateInto(
  tx: Transaction,
  {
    householdId,
    planning,
    plan,
    now,
    actor,
  }: {
    householdId: string;
    planning: Planning;
    plan: Plan;
    now: Temporal.Instant;
    actor: string;
  },
  occurrence: PlannedOccurrence,
  task: { id: string; duration: number },
  /**
   * Who a head gave it to in this draft (ADR-0006 §2), if they are still in the allocation; `null` if
   * a head took it away from everyone, which counts for nothing in a household of one.
   */
  placedWith?: string | null,
): Promise<PlanChange | undefined> {
  const { calendar } = planning;
  const week = {
    start: Temporal.PlainDate.from(plan.weekStart),
    end: Temporal.PlainDate.from(plan.weekEnd),
  };
  const inWeek = {
    ...occurrence,
    window: clip(occurrence.window, {
      start: week.start.toZonedDateTime(calendar.timeZone),
      end: week.end.toZonedDateTime(calendar.timeZone),
    }),
  };
  const only = await onlyMemberOf(tx);
  const isLeft = placedWith === null && only === undefined;
  // Shares and availability count over the days at home still to come, as when drafting.
  const away = [
    ...(await awayIn(tx, week, only)),
    ...goneDays(week, householdDate(now, calendar.timeZone)),
  ];
  const planned = await plannedIn(tx, plan.id, calendar.timeZone);
  const ofWeek = planned.filter(isWorkOf(plan.id));
  const inPlan = [...ofWeek.map((other) => other.task), task.id];
  const people = await membersOf(tx, planning, week, away, inPlan, only);
  const loads = new Map<string, number>();
  for (const { memberId, cost } of ofWeek) {
    if (memberId === null || cost === null) continue;
    loads.set(memberId, (loads.get(memberId) ?? 0) + cost);
  }
  const rules = await rulesByTask(tx, only);
  const links = await earlierLinks(tx, week.start, calendar.timeZone, rules, [...planned, inWeek]);
  const allocation = allocate({
    week: week.start,
    calendar,
    rebalanceRate: rebalanceRates[planning.rebalance],
    members: people.map((member) => ({ ...member, load: loads.get(member.id) ?? 0 })),
    // A one-off's burden is the prior, as it is never compared (ADR-0003 §3a, clarification).
    tasks: allocationTasks(
      [task],
      people,
      rules,
      await householdBurdens(tx, householdDate(now, calendar.timeZone)),
    ),
    // Who can do it goes by what is left of its window or its own days, as when drafting.
    occurrences: isLeft
      ? []
      : [
          {
            ...inWeek,
            window: windowLeft(inWeek.days ?? inWeek.window, now, calendar) ?? inWeek.window,
          },
        ],
    preAssigned: new Map(
      people.filter(({ id }) => id === placedWith).map(({ id }) => [occurrence.id, id]),
    ),
    ...links,
    partners: await linkPartners(tx, rules, planned, new Set([occurrence.id]), links.pairedAmong),
  });
  const window = {
    windowStart: new Date(inWeek.window.start.epochMilliseconds),
    windowEnd: new Date(inWeek.window.end.epochMilliseconds),
  };
  const occurrenceRow = await store(tx, householdId, occurrence);
  const [assigned] = allocation.assignments;
  const [unassigned] = allocation.unassigned;
  const [added] = await tx
    .insert(assignments)
    .values({
      householdId: householdId,
      planId: plan.id,
      occurrenceId: occurrenceRow,
      ...window,
      ...(assigned
        ? { memberId: assigned.member, cost: assigned.cost, reason: assigned.reason }
        : { unassignedCause: isLeft ? 'unassigned by head' : unassigned?.cause }),
    })
    .returning({ id: assignments.id });
  if (!added) throw new Error('No assignment was written.');
  await announceChange(tx, plan.status === 'draft' ? 'draft' : 'plan', actor);
  if (plan.status === 'draft') {
    await tx
      .update(plans)
      .set({ version: nextVersion(plans) })
      .where(eq(plans.id, plan.id));
  }
  return assigned && { member: assigned.member, assignment: added.id };
}

/**
 * Whether an occurrence in plan `planId`, done in plan `doneIn` if it is, is work of its week: not
 * one carried over but done before that began (ADR-0002 §2, clarification).
 */
export const isWorkOf =
  (planId: string) =>
  ({ doneIn }: { doneIn: string | null }) =>
    doneIn === null || doneIn === planId;

/** What plan `planId` holds, as linking and counting loads need it. */
async function plannedIn(tx: Transaction, planId: string, timeZone: string) {
  const rows = await tx
    .select({
      stored: occurrences.id,
      task: occurrences.taskId,
      date: scheduleDate,
      windowStart: assignments.windowStart,
      windowEnd: assignments.windowEnd,
      memberId: assignments.memberId,
      cost: assignments.cost,
      /** The plan of the week it was done in, if it is. */
      doneIn: completions.planId,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .leftJoin(completions, eq(completions.occurrenceId, occurrences.id))
    .where(eq(assignments.planId, planId));
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  return rows.map(({ windowStart, windowEnd, ...row }) => {
    const date = Temporal.PlainDate.from(row.date);
    const window = { start: zoned(windowStart), end: zoned(windowEnd) };
    return { ...row, id: occurrenceId(row.task, date), date, window };
  });
}

/**
 * Stores an occurrence with its own window, unless another plan holds it already and it is open: then
 * it stays as it is. Gives its row's id.
 */
async function store(tx: Transaction, householdId: string, occurrence: PlannedOccurrence) {
  const [row] = await tx
    .insert(occurrences)
    .values({
      householdId,
      taskId: occurrence.task,
      date: occurrence.date.toString(),
      windowStart: new Date(occurrence.window.start.epochMilliseconds),
      windowEnd: new Date(occurrence.window.end.epochMilliseconds),
    })
    .onConflictDoUpdate({
      target: [occurrences.householdId, occurrences.taskId, occurrences.date],
      // No plan closes it any more.
      set: { closedByPlan: null },
      setWhere: eq(occurrences.status, 'open'),
    })
    .returning({ id: occurrences.id });
  if (!row) throw new Error('No occurrence was written.');
  return row.id;
}
