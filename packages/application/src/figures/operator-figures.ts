import {
  areas,
  assignments,
  completionCredits,
  completions,
  householdPaused,
  households,
  inHousehold,
  members,
  occurrences,
  plans,
  queueJob,
  startedHouseholds,
  swaps,
  tasks,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import {
  figuresOver,
  type Figures,
  type HouseholdFigures,
  type PlannedWork,
} from '@householdr/domain';
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import * as v from 'valibot';
import type { Clock, Flags } from '../ports';
import { nextMonth } from './figures-from';

interface FiguresContext {
  db: Database;
  clock: Clock;
  flags: Flags;
  queue: JobQueue;
}

/** The figures, and the month they are over. */
export interface FiguresReport {
  month: Temporal.PlainYearMonth;
  figures: Figures;
}

type FiguresResult =
  | ({ ok: true } & FiguresReport)
  /** Not every household can switch it off yet (ADR-0052 §7). */
  | { ok: false; error: 'not-released' }
  /** The operator didn't say when the privacy text takes effect (§5), or not with a date. */
  | { ok: false; error: 'no-day' }
  /** The last finished month didn't begin after that day. */
  | { ok: false; error: 'too-early' }
  /** A household couldn't be read, so there is no report: the kind of error, never which one (§4). */
  | { ok: false; error: 'failed'; kind: string };

/**
 * The operator's figures over all households, for the last finished calendar month in UTC (ADR-0052
 * §3): only what enough households are behind, rounded (§4). `since` is the day the privacy text about
 * them takes effect: nothing from before the day after it counts (§5). It reads one
 * household at a time, keeps what it read in memory only, and says nothing about any, also when it
 * fails. The worker logs that a report was made and for which month, before it is shown.
 */
export async function operatorFigures(
  { db, clock, flags, queue }: FiguresContext,
  { since }: { since: string | undefined },
): Promise<FiguresResult> {
  if (!flags.isOn('operator-figures')) return { ok: false, error: 'not-released' };
  const inEffect = v.safeParse(v.pipe(v.string(), v.isoDate(), v.transform(dateOf)), since);
  if (!inEffect.success || inEffect.output === null) return { ok: false, error: 'no-day' };
  const end = nextMonth(clock.now()).subtract({ months: 1 });
  const period: Period = { start: end.subtract({ months: 1 }), end, inEffect: inEffect.output };
  if (Temporal.PlainDate.compare(period.start, period.inEffect) <= 0) {
    return { ok: false, error: 'too-early' };
  }
  const counted: HouseholdFigures[] = [];
  for (const id of await startedHouseholds(db)) {
    try {
      const one = await inHousehold(db, id, (tx) => householdFigures(tx, id, period));
      if (one) counted.push(one);
    } catch (error) {
      return { ok: false, error: 'failed', kind: kindOf(error) };
    }
  }
  const month = period.start.toPlainYearMonth();
  await db.transaction((tx) => queueJob(queue, tx, 'figures-made', { month: month.toString() }));
  return { ok: true, month, figures: figuresOver(counted) };
}

const postgresCode = /^[0-9A-Z]{5}$/;

/**
 * What kind of error it is: PostgreSQL's code, or else its class. Its message, or its cause's, may
 * hold a household's id, so neither is passed on (ADR-0052 §4).
 */
function kindOf(error: unknown): string {
  let at = error;
  while (at instanceof Error && at.cause instanceof Error) at = at.cause;
  if (!(at instanceof Error)) return 'unknown';
  const code = 'code' in at && typeof at.code === 'string' ? at.code : '';
  return postgresCode.test(code) ? code : at.constructor.name;
}

/** `text` as a date, or null for one that doesn't exist, such as 30 February. */
function dateOf(text: string): Temporal.PlainDate | null {
  try {
    return Temporal.PlainDate.from(text);
  } catch {
    return null;
  }
}

/** The month that counts, up to `end`, and the day the privacy text is `inEffect`. */
interface Period {
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
  inEffect: Temporal.PlainDate;
}

/** What counts of household `id`, or undefined if it isn't counted (ADR-0052 §3, §5). */
async function householdFigures(
  tx: Transaction,
  id: string,
  period: Period,
): Promise<HouseholdFigures | undefined> {
  const [household] = await tx
    .select({
      country: households.country,
      timeZone: households.timeZone,
      firstPlanWeek: households.firstPlanWeek,
      from: households.figuresFrom,
    })
    .from(households)
    .where(
      and(
        isNull(households.closedAt),
        isNotNull(households.firstPlanWeek),
        eq(households.helpsImprove, true),
        eq(households.leftOutOfFigures, false),
        or(isNull(households.figuresFrom), lte(households.figuresFrom, period.start.toString())),
      ),
    );
  // It may have closed or been paused since it was listed.
  if (!household?.firstPlanWeek || (await householdPaused(tx, id))) return undefined;
  // The first day a plan week can begin on to count: after the privacy text took effect, and once it counts again.
  const earliest = period.inEffect.add({ days: 1 }).toString();
  const counts = household.from && household.from > earliest ? household.from : earliest;
  const weeks = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(
      and(
        eq(plans.status, 'published'),
        gte(plans.weekStart, counts),
        gt(plans.weekEnd, period.start.toString()),
        lte(plans.weekEnd, period.end.toString()),
      ),
    );
  const planned = await plannedWork(tx, new Set(weeks.map((week) => week.id)));
  const eighth = Temporal.PlainDate.from(household.firstPlanWeek).add({ weeks: 8 });
  const after = eighth.add({ weeks: 1 });
  const eighthCounts =
    eighth.toString() >= counts &&
    Temporal.PlainDate.compare(after, period.start) > 0 &&
    Temporal.PlainDate.compare(after, period.end) <= 0;
  return {
    country: household.country,
    active: (await adultsWhoDid(tx, period.start, period.end, 'UTC')).size >= 2,
    stayed: eighthCounts
      ? (await adultsWhoDid(tx, eighth, after, household.timeZone)).size > 0
      : null,
    weeks: weeks.length,
    planned: planned.map(({ work }) => work),
    tasks: await readyMadeTasks(
      tx,
      planned.map(({ taskId }) => taskId),
    ),
  };
}

/**
 * What the published plans in `weeks` gave to an adult first, each occurrence once (ADR-0052 §3):
 * nothing that was given to a child, swapped with one or done by one, in whichever week.
 */
async function plannedWork(tx: Transaction, weeks: ReadonlySet<string>) {
  if (weeks.size === 0) return [];
  const inWeeks = tx
    .select({ id: assignments.occurrenceId })
    .from(assignments)
    .where(inArray(assignments.planId, [...weeks]));
  const given = await tx
    .select({
      assignment: assignments.id,
      occurrence: assignments.occurrenceId,
      plan: assignments.planId,
      role: members.role,
      reason: assignments.reason,
      taskId: tasks.id,
      template: tasks.template,
      minutes: tasks.duration,
      area: areas.template,
      donePlan: completions.planId,
      completion: completions.id,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(members, eq(members.id, assignments.memberId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .leftJoin(areas, eq(areas.id, tasks.areaId))
    .leftJoin(completions, eq(completions.occurrenceId, occurrences.id))
    .where(and(eq(plans.status, 'published'), inArray(assignments.occurrenceId, inWeeks)))
    .orderBy(asc(plans.weekStart));
  const byChildren = await completedByChildren(tx);
  const swapped = await swappedWithChildren(tx);
  return [...Map.groupBy(given, ({ occurrence }) => occurrence).values()].flatMap((all) => {
    const [first] = all;
    if (!first || !weeks.has(first.plan)) return [];
    if (all.some(({ role, assignment }) => role === 'child' || swapped.has(assignment))) return [];
    if (first.completion !== null && byChildren.has(first.completion)) return [];
    const work: PlannedWork = {
      template: first.template,
      area: first.area,
      minutes: first.minutes,
      done: first.donePlan === first.plan,
      byHand: first.reason === 'swapped' || first.reason === 'assigned by head',
    };
    return { taskId: first.taskId, work };
  });
}

/** The assignments that a child gave or took in a swap, whoever has them now. */
async function swappedWithChildren(tx: Transaction): Promise<ReadonlySet<string>> {
  const rows = await tx
    .selectDistinct({ give: swaps.give, take: swaps.take })
    .from(swaps)
    .innerJoin(members, or(eq(members.id, swaps.fromMember), eq(members.id, swaps.toMember)))
    .where(and(eq(swaps.status, 'accepted'), eq(members.role, 'child')));
  return new Set(rows.flatMap(({ give, take }) => (take === null ? give : [give, take])));
}

/** The completions that credit a child, also with an adult. */
async function completedByChildren(tx: Transaction): Promise<ReadonlySet<string>> {
  const rows = await tx
    .selectDistinct({ id: completionCredits.completionId })
    .from(completionCredits)
    .innerJoin(members, eq(members.id, completionCredits.memberId))
    .where(eq(members.role, 'child'));
  return new Set(rows.map(({ id }) => id));
}

/** The adults who completed something without a child, from `start` until `end` in `timeZone`. */
async function adultsWhoDid(
  tx: Transaction,
  start: Temporal.PlainDate,
  end: Temporal.PlainDate,
  timeZone: string,
): Promise<ReadonlySet<string>> {
  const at = (day: Temporal.PlainDate) => new Date(day.toZonedDateTime(timeZone).epochMilliseconds);
  const rows = await tx
    .select({ completion: completions.id, member: completionCredits.memberId })
    .from(completions)
    .innerJoin(completionCredits, eq(completionCredits.completionId, completions.id))
    .where(and(gte(completions.at, at(start)), lt(completions.at, at(end))));
  const byChildren = await completedByChildren(tx);
  return new Set(
    rows.flatMap(({ completion, member }) => (byChildren.has(completion) ? [] : member)),
  );
}

/** The ready-made tasks the household has now, and those `planned` in the month and removed since. */
async function readyMadeTasks(
  tx: Transaction,
  planned: string[],
): Promise<HouseholdFigures['tasks']> {
  const rows = await tx
    .select({ template: tasks.template, minutes: tasks.duration })
    .from(tasks)
    .where(
      and(
        isNotNull(tasks.template),
        or(eq(tasks.removed, false), inArray(tasks.id, [...new Set(planned)])),
      ),
    );
  return rows.flatMap(({ template, minutes }) => (template ? { template, minutes } : []));
}
