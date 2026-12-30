import {
  areas,
  assignments,
  completionCredits,
  completions,
  inHousehold,
  members,
  occurrences,
  plans,
  tasks,
  type Transaction,
} from '@householdr/db';
import { can, householdDate } from '@householdr/domain';
import { and, desc, eq, inArray, isNotNull, lte, min } from 'drizzle-orm';
import { planningOf } from '../plans/planning';
import type { Area } from '../tasks/areas';
import { areaNameOf, byName, taskNameOf, type NamedTask } from '../tasks/task-name';
import type { HouseholdContext } from './membership';

/** How many finished weeks count, and how many tasks are named (ADR-0052 §1). */
const weeksShown = 12;
const tasksShown = 10;

/**
 * A finished plan week, from its first day until the day before `end`: the minutes it planned, and
 * those of them that are done.
 */
interface PlannedWeek {
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
  minutes: number;
  done: number;
}

type HouseholdInsightsResult =
  | {
      ok: true;
      /** The last finished weeks that had a published plan since they joined, newest first. */
      weeks: PlannedWeek[];
      /** Whether earlier ones are left out, as they joined after them. */
      sinceJoined: boolean;
      /** Whether work in them is done but waits for a head's approval, so it doesn't count yet. */
      waits: boolean;
      /** What those weeks planned in each area, the most first; null for tasks without one. */
      areas: { area: Area | null; minutes: number }[];
      /** The tasks they planned the most time for, the most first. */
      tasks: { task: NamedTask; minutes: number }[];
    }
  | { ok: false; error: 'not-allowed' };

/**
 * How much time the household's work takes, for every member (ADR-0052 §1): the minutes set now for
 * what the published plans of its last finished weeks gave to someone, and how much of each week's is
 * done by now. It says nothing of who had it or did it (§2). Work carried over to later weeks counts
 * once, in the first week it was given in, also as done. It starts with the week the reader joined
 * in, whose plan they could see (§2).
 */
export async function householdInsights(
  context: HouseholdContext,
): Promise<HouseholdInsightsResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { calendar } = await planningOf(tx);
    const today = householdDate(context.clock.now(), calendar.timeZone).toString();
    const [self] = await tx
      .select({ joinedAt: members.joinedAt })
      .from(members)
      .where(eq(members.id, context.member.id));
    if (!self) throw new Error('The member is gone.');
    const joined = Temporal.Instant.fromEpochMilliseconds(self.joinedAt.getTime());
    const joinedOn = householdDate(joined, calendar.timeZone).toString();
    const finished = await tx
      .select({ start: plans.weekStart, end: plans.weekEnd })
      .from(plans)
      .where(and(eq(plans.status, 'published'), lte(plans.weekEnd, today)))
      .orderBy(desc(plans.weekStart))
      .limit(weeksShown);
    const weeks = finished.filter(({ end }) => end > joinedOn);
    const planned = await plannedIn(
      tx,
      weeks.map(({ start }) => start),
    );
    const waiting = await waitingForApproval(tx);
    const byWeek = totals(planned, ({ week }) => week);
    const doneByWeek = totals(
      planned.filter(({ occurrence, status }) => status === 'done' && !waiting.has(occurrence)),
      ({ week }) => week,
    );
    const byArea = totals(planned, ({ task }) => task.areaId);
    const byTask = totals(planned, ({ task }) => task.id);
    const named = new Map(planned.map(({ task }) => [task.id, task]));
    const areaRows = await tx
      .select({ id: areas.id, name: areas.name, template: areas.template })
      .from(areas);
    const areaOf = new Map(areaRows.map((row) => [row.id, { id: row.id, ...areaNameOf(row) }]));
    return {
      ok: true as const,
      weeks: weeks.map(({ start, end }) => ({
        start: Temporal.PlainDate.from(start),
        end: Temporal.PlainDate.from(end),
        minutes: byWeek.get(start) ?? 0,
        done: doneByWeek.get(start) ?? 0,
      })),
      sinceJoined: weeks.length < finished.length,
      waits: planned.some(({ occurrence }) => waiting.has(occurrence)),
      areas: Array.from(byArea, ([id, minutes]) => ({
        area: (id && areaOf.get(id)) || null,
        minutes,
      })).sort((a, b) => b.minutes - a.minutes || compareAreas(a.area, b.area)),
      tasks: [...byTask]
        .flatMap(([id, minutes]) => {
          const task = named.get(id);
          return task ? [{ task: { id, ...taskNameOf(task) }, minutes }] : [];
        })
        .sort((a, b) => b.minutes - a.minutes || byName(a.task, b.task))
        .slice(0, tasksShown),
    };
  });
}

/** What was given to someone first in one of the published plans of `weeks`, each with its task. */
async function plannedIn(tx: Transaction, weeks: string[]) {
  const first = tx
    .select({ occurrence: assignments.occurrenceId, week: min(plans.weekStart).as('week') })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .where(and(eq(plans.status, 'published'), isNotNull(assignments.memberId)))
    .groupBy(assignments.occurrenceId)
    .as('first');
  return tx
    .select({
      week: first.week,
      occurrence: occurrences.id,
      status: occurrences.status,
      task: {
        id: tasks.id,
        name: tasks.name,
        template: tasks.template,
        duration: tasks.duration,
        areaId: tasks.areaId,
      },
    })
    .from(first)
    .innerJoin(occurrences, eq(occurrences.id, first.occurrence))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(inArray(first.week, weeks));
}

/** What a head still has to approve, which counts nowhere until then (ADR-0006 §4). */
async function waitingForApproval(tx: Transaction): Promise<ReadonlySet<string>> {
  const rows = await tx
    .select({ occurrence: completions.occurrenceId })
    .from(completions)
    .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id))
    .where(eq(completionCredits.approval, 'pending'));
  return new Set(rows.map(({ occurrence }) => occurrence));
}

type Planned = Awaited<ReturnType<typeof plannedIn>>[number];

/** The minutes of `planned` added up by `key`. */
function totals<Key>(planned: Planned[], key: (one: Planned) => Key): Map<Key, number> {
  const sums = new Map<Key, number>();
  for (const one of planned) {
    sums.set(key(one), (sums.get(key(one)) ?? 0) + one.task.duration);
  }
  return sums;
}

/** By name, and no area after the others. */
function compareAreas(a: Area | null, b: Area | null): number {
  if (a && b) return byName(a, b);
  return Number(a === null) - Number(b === null);
}
