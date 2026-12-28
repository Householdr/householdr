import { absences, awayPeriods, households, type Transaction } from '@householdr/db';
import {
  can,
  type HouseholdCalendar,
  type Member,
  type PlanTimings,
  type PlanWeek,
  type RebalancePreset,
} from '@householdr/domain';
import { and, eq, gte, lt } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdsContext } from '../households/context';
import type { Clock, Flags } from '../ports';
import { calendarColumns, calendarOf } from '../shares/member-share';

/**
 * Who acts on a household's plans: a member of it, or the scheduler at the household's draft and
 * publish times (ADR-0006 §2, ADR-0023 §4).
 */
export interface PlanContext extends HouseholdsContext {
  clock: Clock;
  householdId: string;
  member: Member | 'scheduler';
}

/** A household as planning reads it (ADR-0001 §1). */
export interface Planning {
  calendar: HouseholdCalendar;
  timings: PlanTimings;
  /** The first day of its first plan week; none while it is in setup (ADR-0007 §2). */
  firstWeek: Temporal.PlainDate | undefined;
  /** Whether it started now, whose first draft waits for a head (ADR-0007 §3). */
  startedNow: boolean;
  rebalance: RebalancePreset;
  /** Those of whoever plans, for whether the household is a household of one (ADR-0036, CODE-20). */
  flags: Flags | undefined;
}

/**
 * The household's planning settings. `lock` makes everyone else who takes it wait until the
 * transaction ends, so that a scheduler and a head never draft or publish at once, and so that what
 * drafting, settling and ending a membership read doesn't change meanwhile.
 *
 * The order: the household first, then a member, then anything else. A use case that changes what
 * those read, or that locks several of these rows, takes this lock before anything else, and reads
 * the time after it. The exceptions are a one-off's details, which only a draft reads, and a
 * comparison answer: a draft being made meanwhile leaves a change to them out, and it counts from
 * the next one.
 *
 * The strength: `no key update`, which doesn't hold up a row that only refers to the household, as
 * every insert does. Such an insert may come after a member's row is locked, so holding it up could
 * be a deadlock. It also means that inserting alone doesn't wait for this lock: take it.
 *
 * Whoever drafts, allocates or re-allocates passes on its context's `flags`.
 */
export async function planningOf(
  tx: Transaction,
  { lock = false, flags }: { lock?: boolean; flags?: Flags | undefined } = {},
): Promise<Planning> {
  const query = tx
    .select({
      ...calendarColumns,
      firstPlanWeek: households.firstPlanWeek,
      startedNow: households.startedNow,
      draftHours: households.draftHours,
      publishHours: households.publishHours,
      rebalance: households.rebalance,
    })
    .from(households);
  const [row] = lock ? await query.for('no key update') : await query;
  if (!row) throw new Error('The household is gone.');
  return {
    calendar: calendarOf(row),
    timings: { draft: row.draftHours, publish: row.publishHours },
    firstWeek: row.firstPlanWeek === null ? undefined : Temporal.PlainDate.from(row.firstPlanWeek),
    startedNow: row.startedNow,
    rebalance: row.rebalance,
    flags,
  };
}

/**
 * The household's periods away (ADR-0005 §5) that touch the days from `from` up to and without
 * `before`, or all of them without either. In a household of one, the days `only` member planned to
 * be away are the household's too (ADR-0036 §2).
 */
export async function awayPeriodsOf(
  tx: Transaction,
  {
    from,
    before,
    only,
  }: { from?: Temporal.PlainDate; before?: Temporal.PlainDate; only?: string | undefined },
) {
  const touching = (table: typeof awayPeriods | typeof absences) =>
    and(
      from && gte(table.lastDay, from.toString()),
      before && lt(table.firstDay, before.toString()),
    );
  const rows = await tx
    .select({ from: awayPeriods.firstDay, to: awayPeriods.lastDay })
    .from(awayPeriods)
    .where(touching(awayPeriods));
  if (only !== undefined) {
    const own = await tx
      .select({ from: absences.firstDay, to: absences.lastDay })
      .from(absences)
      .where(and(eq(absences.memberId, only), touching(absences)));
    rows.push(...own);
  }
  return rows.map((row) => ({
    from: Temporal.PlainDate.from(row.from),
    to: Temporal.PlainDate.from(row.to),
  }));
}

/** The household's periods away that touch `week`, with those of its `only` member, if it has one. */
export const awayIn = (tx: Transaction, week: PlanWeek, only?: string) =>
  awayPeriodsOf(tx, { from: week.start, before: week.end, only });

/**
 * The household's periods away from `from` up to the end of `week`: those that touch the week, and,
 * for a `from` before it, those since, which a "since last done" clock skips (ADR-0004 §8).
 */
export const awaySince = (
  tx: Transaction,
  from: Temporal.PlainDate,
  week: PlanWeek,
  only?: string,
) =>
  awayPeriodsOf(tx, {
    from: Temporal.PlainDate.compare(from, week.start) < 0 ? from : week.start,
    before: week.end,
    only,
  });

/** A day of the calendar as `YYYY-MM-DD`: one that exists, unlike 30 February. */
const day = v.pipe(
  v.string(),
  v.isoDate(),
  v.rawTransform(({ dataset, addIssue, NEVER }) => {
    try {
      return Temporal.PlainDate.from(dataset.value, { overflow: 'reject' });
    } catch {
      addIssue();
      return NEVER;
    }
  }),
);

/** Which plan week (CODE-12): any of its days. */
export const weekInput = v.object({ week: day });

/**
 * Whether the context may draft and publish plans: the scheduler, or a head with two factors, who
 * sees and changes drafts and publishes early (ADR-0006 §2).
 */
export const mayDraft = (context: PlanContext) =>
  context.member === 'scheduler' || can(context.member, { action: 'plan.draft' });
