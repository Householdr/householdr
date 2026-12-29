import {
  announceChange,
  assignments,
  members,
  occurrences,
  plans,
  scheduleDate,
  type Transaction,
} from '@householdr/db';
import {
  awayThroughout,
  clip,
  householdDate,
  occurrenceId,
  oneOffOccurrence,
  planWeek,
  windowDays,
  type Absence,
  type PlanTask,
  type PlanWeek,
  type Window,
} from '@householdr/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { onlyMemberOf } from '../households/household-of-one';
import { notifyPlanChanged } from '../notifications/notify';
import { allocateInto } from '../plans/allocate-into';
import type { Change } from '../plans/next-time';
import { awayIn, type Planning } from '../plans/planning';
import { takeOut } from './removal';

// Where a one-off task goes once it is added or gets other days, for the use cases that do so
// (CODE-27). Their callers hold the household's planning lock.

/**
 * Where a one-off just added or changed is: in a published plan, with who has it, if anyone; in one
 * that isn't published yet, whose draft only heads see (ADR-0006 §2); or nowhere yet.
 */
export type OneOffPlace =
  | { in: 'published'; member: { id: string; name: string } | null }
  | { in: 'later' }
  | { in: 'none' };

/** Where a one-off is, and the days it can still be done on, both included. */
export interface PlacedOneOff {
  days: Absence;
  place: OneOffPlace;
}

/** A one-off task as placing it needs it. */
interface OneOff {
  id: string;
  duration: number;
  date: Temporal.PlainDate;
  deadline?: Temporal.PlainDate | undefined;
}

type Placing = Change & { planning: Planning };

/**
 * Places a one-off that is in no plan (ADR-0006 §3). When the last week it can be in has a plan
 * already, a draft or published, it is allocated into that plan on its own, without touching what is
 * assigned there; otherwise the drafts still to come place it, in a quiet week or the last one
 * (ADR-0004 §4, clarification).
 */
export async function placeOneOff(
  tx: Transaction,
  placing: Placing,
  oneOff: OneOff,
): Promise<PlacedOneOff> {
  const { planning, now } = placing;
  const today = householdDate(now, planning.calendar.timeZone);
  const { window } = oneOffOccurrence(oneOff.date, oneOff.deadline, planning.calendar);
  const span = windowDays(window);
  const days = daysLeft(span, today);
  const plan = await lastPlan(tx, planning, span, today);
  if (plan === 'to come' || plan === undefined) {
    return { days, place: { in: plan ? 'later' : 'none' } };
  }
  const member = await enter(tx, placing, plan, oneOff);
  return { days, place: await placeIn(tx, plan.status, member) };
}

/**
 * Brings the plans in line with the date and deadline of a one-off, once those changed or its
 * completion was taken back (ADR-0006 §3, clarification). It stays in a plan whose week still fits,
 * with whoever has it. It leaves the others, and if none fits it is placed as a new one; whoever had
 * it in a published plan is told. One that is done, or closed as missed, isn't placed again, as it is
 * done once (ADR-0002 §4, clarification). Gives where it is now; nothing for one that isn't placed
 * again, or whose last day has passed, which stays where it is.
 */
export async function replanOneOff(
  tx: Transaction,
  placing: Placing,
  oneOff: OneOff & Pick<PlanTask, 'onMiss'>,
): Promise<PlacedOneOff | undefined> {
  const { householdId, planning, now, actor } = placing;
  const { calendar } = planning;
  const today = householdDate(now, calendar.timeZone);
  const { window } = oneOffOccurrence(oneOff.date, oneOff.deadline, calendar);
  const span = windowDays(window);
  // Locked, as completing one locks it, so one done meanwhile keeps its place in the plan.
  const stored = await tx
    .select({ id: occurrences.id, status: occurrences.status })
    .from(occurrences)
    .where(eq(occurrences.taskId, oneOff.id))
    .for('update');
  if (stored.some(({ status }) => status === 'done' || status === 'missed')) return undefined;
  // One skipped on this day while the household was away is planned again (ADR-0005 §5).
  await tx
    .delete(occurrences)
    .where(
      and(
        eq(occurrences.taskId, oneOff.id),
        eq(occurrences.date, oneOff.date.toString()),
        eq(occurrences.status, 'away'),
      ),
    );
  const over = Temporal.Instant.compare(window.end.toInstant(), now) <= 0;
  const held = await heldOf(tx, oneOff.id);
  const current = held.filter(
    ({ plan, week }) => plan.status === 'draft' || Temporal.PlainDate.compare(week.end, today) > 0,
  );
  const fits = ({ week }: Held) => over || overlap(week, span);
  // The plans after the first that fits carry it over, unless it lapses before their week.
  const first = current.findIndex(fits);
  const stays = current.filter(
    (one, i) => fits(one) || (first >= 0 && i > first && oneOff.onMiss === 'roll over'),
  );
  const leaves = current.filter((one) => !stays.includes(one));

  for (const { plan, week, member, assignment } of leaves) {
    if (plan.status === 'draft' || member === null) continue;
    await notifyPlanChanged(tx, householdId, now, actor, {
      week: week.start,
      changes: [{ member, assignment }],
    });
  }
  await takeOut(
    tx,
    leaves.map(({ occurrence }) => occurrence),
    leaves.map(({ plan }) => plan.id),
    actor,
  );
  const [stay] = stays;
  if (!stay) {
    // One only the plans of weeks gone by hold is carried over with its new deadline.
    await tx
      .update(occurrences)
      .set({ ...columnsOf(window), closedByPlan: null })
      .where(
        and(
          eq(occurrences.taskId, oneOff.id),
          eq(occurrences.date, oneOff.date.toString()),
          eq(occurrences.status, 'open'),
        ),
      );
    return over ? undefined : placeOneOff(tx, placing, oneOff);
  }

  await giveDays(tx, placing, oneOff, window, {
    stays: [stay, ...stays.slice(1)],
    past: held.filter((one) => !current.includes(one)),
  });
  for (const status of new Set(stays.map(({ plan }) => plan.status))) {
    await announceChange(tx, status === 'draft' ? 'draft' : 'plan', actor);
  }
  if (over) return undefined;
  // It can wait until a later week whose plan was made without it, which would have carried it over.
  const last = await lastPlan(tx, planning, span, today);
  if (last && last !== 'to come' && !stays.some(({ plan }) => plan.id === last.id)) {
    await enter(tx, placing, last, oneOff);
  }
  return {
    days: daysLeft(span, today),
    place: await placeIn(tx, stay.plan.status, stay.member),
  };
}

type Held = Awaited<ReturnType<typeof heldOf>>[number];

/** The plans that hold an open occurrence of one-off `taskId`, soonest first. */
async function heldOf(tx: Transaction, taskId: string) {
  const rows = await tx
    .select({
      occurrence: occurrences.id,
      date: scheduleDate,
      windowStart: occurrences.windowStart,
      windowEnd: occurrences.windowEnd,
      assignment: assignments.id,
      member: assignments.memberId,
      plan: { id: plans.id, status: plans.status },
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .where(and(eq(occurrences.taskId, taskId), eq(occurrences.status, 'open')))
    .orderBy(asc(plans.weekStart));
  return rows.map(({ weekStart, weekEnd, ...row }) => ({
    ...row,
    week: { start: Temporal.PlainDate.from(weekStart), end: Temporal.PlainDate.from(weekEnd) },
  }));
}

/**
 * Gives the occurrence that the plans `stays` hold the days of `oneOff`, `window`. The plans `past`,
 * of weeks that are over, keep it on the day it had then, as an occurrence of their own.
 */
async function giveDays(
  tx: Transaction,
  { householdId, planning: { calendar } }: Placing,
  oneOff: OneOff,
  window: Window,
  { stays, past }: { stays: readonly [Held, ...Held[]]; past: readonly Held[] },
) {
  const [{ occurrence, date, windowStart, windowEnd }] = stays;
  const taskId = oneOff.id;
  const day = oneOff.date.toString();
  const same = date === day && windowEnd.getTime() === window.end.epochMilliseconds;
  await tx
    .update(occurrences)
    .set({
      date: day,
      ...columnsOf(window),
      // With the same days, back from done, it still closes as the next week begins.
      ...(!same && { closedByPlan: null }),
    })
    .where(eq(occurrences.id, occurrence));
  const before = past.filter((one) => one.occurrence === occurrence);
  if (before.length > 0 && date !== day) {
    const [then] = await tx
      .insert(occurrences)
      .values({ householdId, taskId, date, windowStart, windowEnd })
      .returning({ id: occurrences.id });
    if (!then) throw new Error('No occurrence was written.');
    await tx
      .update(assignments)
      .set({ occurrenceId: then.id })
      .where(
        inArray(
          assignments.id,
          before.map(({ assignment }) => assignment),
        ),
      );
  }
  for (const { assignment, week } of stays) {
    if (!overlap(week, windowDays(window))) continue;
    const inWeek = {
      start: week.start.toZonedDateTime(calendar.timeZone),
      end: week.end.toZonedDateTime(calendar.timeZone),
    };
    await tx
      .update(assignments)
      .set(columnsOf(clip(window, inWeek)))
      .where(eq(assignments.id, assignment));
  }
}

const columnsOf = ({ start, end }: Window) => ({
  windowStart: new Date(start.epochMilliseconds),
  windowEnd: new Date(end.epochMilliseconds),
});

const overlap = (a: PlanWeek, b: PlanWeek) =>
  Temporal.PlainDate.compare(a.start, b.end) < 0 && Temporal.PlainDate.compare(b.start, a.end) < 0;

/** The days of `span` left from `today`, both included. */
const daysLeft = (span: PlanWeek, today: Temporal.PlainDate): Absence => ({
  from: Temporal.PlainDate.compare(span.start, today) < 0 ? today : span.start,
  to: span.end.subtract({ days: 1 }),
});

/**
 * Allocates a one-off into `plan` on its own, and tells whoever gets it, if that is published. Gives
 * who that is, if anyone.
 */
async function enter(
  tx: Transaction,
  { householdId, planning, now, actor }: Placing,
  plan: MadePlan,
  { id, duration, date, deadline }: OneOff,
) {
  const { window } = oneOffOccurrence(date, deadline, planning.calendar);
  const change = await allocateInto(
    tx,
    { householdId, planning, plan, now, actor },
    { id: occurrenceId(id, date), task: id, date, window },
    { id, duration },
  );
  if (plan.status === 'published' && change) {
    await notifyPlanChanged(tx, householdId, now, actor, {
      week: Temporal.PlainDate.from(plan.weekStart),
      changes: [change],
    });
  }
  return change?.member ?? null;
}

/** Where a one-off is that `memberId` has in a plan with `status`, or nobody. */
async function placeIn(
  tx: Transaction,
  status: MadePlan['status'],
  memberId: string | null,
): Promise<OneOffPlace> {
  if (status === 'draft') return { in: 'later' };
  if (memberId === null) return { in: 'published', member: null };
  const [member] = await tx
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(eq(members.id, memberId));
  if (!member) throw new Error('Who has the task is gone.');
  return { in: 'published', member };
}

type MadePlan = Pick<typeof plans.$inferSelect, 'id' | 'weekStart' | 'weekEnd' | 'status'>;

/**
 * The plan of the last week a one-off that can be done on the days `span` can be in, as that is where
 * it goes at the latest (ADR-0004 §4, clarification): the one made already, or one still to come.
 * A week the household is away for entirely gets none, so the week before it is the last. There is
 * none either if the household is away for all of `span` (ADR-0005 §5, clarification).
 */
async function lastPlan(
  tx: Transaction,
  { calendar, firstWeek }: Planning,
  span: PlanWeek,
  today: Temporal.PlainDate,
): Promise<MadePlan | 'to come' | undefined> {
  const only = await onlyMemberOf(tx);
  let { end } = span;
  while (Temporal.PlainDate.compare(end, span.start) > 0) {
    const week = planWeek(end.subtract({ days: 1 }), calendar);
    if (Temporal.PlainDate.compare(week.end, today) <= 0) return undefined;
    const [made] = await tx
      .select({
        id: plans.id,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        status: plans.status,
      })
      .from(plans)
      .where(eq(plans.weekStart, week.start.toString()));
    const away = awayThroughout(week, await awayIn(tx, week, only));
    // A draft goes once it is drafted again, if the household is away for all of its week by now.
    if (made && !(away && made.status === 'draft')) return made;
    if (!firstWeek || Temporal.PlainDate.compare(week.start, firstWeek) < 0) return undefined;
    if (!away && Temporal.PlainDate.compare(week.start, today) > 0) {
      return awayThroughout(span, await awayIn(tx, span, only)) ? undefined : 'to come';
    }
    end = week.start;
  }
  return undefined;
}
