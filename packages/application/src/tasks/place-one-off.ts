import {
  announceChange,
  assignments,
  members,
  nextVersion,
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
import { closeDue } from '../plans/closing';
import { plansFrom, type Change } from '../plans/next-time';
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
  onMiss: PlanTask['onMiss'];
}

type Placing = Change & { planning: Planning };

/**
 * Places a one-off that is in no plan (ADR-0006 §3). When the last week it can be in has a plan
 * already, a draft or published, it is allocated into that plan on its own, without touching what is
 * assigned there; otherwise the drafts still to come place it, in a quiet week or the last one
 * (ADR-0004 §4, clarification). The plans made for the weeks after it go by it too (`carryOn`).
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
  const told = new Set<string>();
  const member = await enter(tx, placing, plan, oneOff, told);
  await carryOn(tx, placing, oneOff, { after: plan.weekStart, holds: new Set([plan.id]), told });
  return { days, place: await placeIn(tx, plan.status, member) };
}

/**
 * Brings the plans in line with a one-off, once its date, deadline or on-miss policy changed or its
 * completion was taken back (ADR-0006 §3, clarification). It stays in a plan whose week still fits,
 * with whoever has it. It leaves the others, and if none fits it is placed as a new one; whoever had
 * it in a published plan is told. One that is done, or closed as missed, isn't placed again, as it is
 * done once (ADR-0002 §4, clarification). Gives where it is now; nothing for one that isn't placed
 * again, or whose last day has passed, which stays where it is.
 */
export async function replanOneOff(
  tx: Transaction,
  placing: Placing,
  oneOff: OneOff,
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
  const before = held.filter((one) => !current.includes(one));
  // Weeks gone by had it on this day, so a plan of a later week only carries it over.
  const past = before.filter(({ date }) => date === oneOff.date.toString()).at(-1);
  const fits = ({ week }: Held) =>
    overlap(week, span) || (over && (oneOff.onMiss === 'roll over' || !past));
  const first = current.findIndex(fits);
  const stays = current.filter(
    ({ week }, i) => i === first || (first >= 0 && i > first && carriesInto(oneOff, span, week)),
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
  const holds = new Set(stays.map(({ plan }) => plan.id));
  const [stay] = stays;
  if (!stay) {
    if (past) {
      await tx
        .update(occurrences)
        .set({ ...columnsOf(window), closedByPlan: null })
        .where(eq(occurrences.id, past.occurrence));
      const into = await carryOn(tx, placing, oneOff, { after: past.week.start.toString(), holds });
      if (into) {
        const place = await placeIn(tx, into.status, into.member);
        return over ? undefined : { days: daysLeft(span, today), place };
      }
    }
    return over ? undefined : placeOneOff(tx, placing, oneOff);
  }

  await giveDays(tx, placing, oneOff, window, {
    stays: [stay, ...stays.slice(1)],
    past: before,
  });
  await carryOn(tx, placing, oneOff, { after: stay.week.start.toString(), holds });
  if (over) return undefined;
  return {
    days: daysLeft(span, today),
    place: await placeIn(tx, stay.plan.status, stay.member),
  };
}

/** Whether the plan of a later `week` carries over a one-off still open that can be done on `span`. */
const carriesInto = ({ onMiss }: OneOff, span: PlanWeek, week: PlanWeek) =>
  onMiss === 'roll over' || Temporal.PlainDate.compare(span.end, week.start) > 0;

/**
 * Brings the plans made already for the weeks after the one that starts on `after`, whose plan has
 * the one-off, in line with it, as if it had been there when they were made (ADR-0002 §2,
 * clarifications): each carries it over, on its own, unless it lapses before that week. Then the first
 * of them closes it. `holds` are the plans that have it already, and `told` who heard of it: carried
 * over to the same member, it is still one change. Gives the first plan it enters, with who has it.
 */
async function carryOn(
  tx: Transaction,
  placing: Placing,
  oneOff: OneOff,
  {
    after,
    holds,
    told = new Set(),
  }: { after: string; holds: ReadonlySet<string>; told?: Set<string> },
) {
  const { planning, now } = placing;
  const { calendar } = planning;
  const { window } = oneOffOccurrence(oneOff.date, oneOff.deadline, calendar);
  const span = windowDays(window);
  const only = await onlyMemberOf(tx);
  let entered: { status: MadePlan['status']; member: string | null } | undefined;
  for (const { plan, week } of await plansFrom(tx, householdDate(now, calendar.timeZone))) {
    if (plan.weekStart <= after || holds.has(plan.id)) continue;
    if (await isGoing(tx, plan, week, only)) continue;
    if (!carriesInto(oneOff, span, week)) {
      await tx
        .update(occurrences)
        .set({ closedByPlan: plan.id })
        .where(
          and(
            eq(occurrences.taskId, oneOff.id),
            eq(occurrences.date, oneOff.date.toString()),
            eq(occurrences.status, 'open'),
          ),
        );
      // That week can have begun, so it is due now.
      await closeDue(tx, now, calendar.timeZone);
      break;
    }
    const member = await enter(
      tx,
      placing,
      plan,
      oneOff,
      told,
      windowIn(week, window, oneOff.onMiss === 'roll over', calendar),
    );
    entered ??= { status: plan.status, member };
  }
  return entered;
}

/**
 * When a one-off that can be done in `window` can be done in `week`, whose plan has it: on its own days
 * there, or at any time if the plan carries it over (ADR-0002 §2, clarification), as it does one whose
 * own days don't reach that week.
 */
function windowIn(
  week: PlanWeek,
  window: Window,
  carried: boolean,
  calendar: Planning['calendar'],
) {
  const inWeek = {
    start: week.start.toZonedDateTime(calendar.timeZone),
    end: week.end.toZonedDateTime(calendar.timeZone),
  };
  return carried || !overlap(week, windowDays(window)) ? inWeek : clip(window, inWeek);
}

/** Whether `plan` is a draft that goes once it is drafted again: the household is away all `week`. */
const isGoing = async (tx: Transaction, plan: MadePlan, week: PlanWeek, only?: string) =>
  plan.status === 'draft' && awayThroughout(week, await awayIn(tx, week, only));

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
      until: assignments.windowEnd,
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
 * of weeks that are over, keep it on the day it had then, as an occurrence of their own. A draft that
 * has it on other days moves on to a new version, so a head publishes it as it is now (ADR-0019 §5).
 */
async function giveDays(
  tx: Transaction,
  { householdId, planning: { calendar }, actor }: Placing,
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
    .set({ date: day, ...columnsOf(window), closedByPlan: null })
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
  const rolled = before.length > 0 && date === day;
  const changed: Held['plan'][] = [];
  for (const [i, { assignment, week, plan, until }] of stays.entries()) {
    // The first week it is in has it on its own days.
    const carried = oneOff.onMiss === 'roll over' && (i > 0 || rolled);
    const columns = columnsOf(windowIn(week, window, carried, calendar));
    await tx.update(assignments).set(columns).where(eq(assignments.id, assignment));
    if (!same || columns.windowEnd.getTime() !== until.getTime()) changed.push(plan);
  }
  const drafts = changed.filter(({ status }) => status === 'draft').map(({ id }) => id);
  if (drafts.length > 0) {
    await tx
      .update(plans)
      .set({ version: nextVersion(plans) })
      .where(inArray(plans.id, drafts));
    await announceChange(tx, 'draft', actor);
  }
  if (drafts.length < changed.length) await announceChange(tx, 'plan', actor);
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
 * Allocates a one-off into `plan` on its own, and tells whoever gets it, if that is published and they
 * weren't `told` yet. Gives who that is, if anyone.
 */
async function enter(
  tx: Transaction,
  { householdId, planning, now, actor }: Placing,
  plan: MadePlan,
  { id, duration, date, deadline }: OneOff,
  told: Set<string>,
  window = oneOffOccurrence(date, deadline, planning.calendar).window,
) {
  const change = await allocateInto(
    tx,
    { householdId, planning, plan, now, actor },
    { id: occurrenceId(id, date), task: id, date, window },
    { id, duration },
  );
  if (plan.status === 'published' && change && !told.has(change.member)) {
    told.add(change.member);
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
    if (made && !(await isGoing(tx, made, week, only))) return made;
    if (!firstWeek || Temporal.PlainDate.compare(week.start, firstWeek) < 0) return undefined;
    if (
      Temporal.PlainDate.compare(week.start, today) > 0 &&
      !awayThroughout(week, await awayIn(tx, week, only))
    ) {
      return awayThroughout(span, await awayIn(tx, span, only)) ? undefined : 'to come';
    }
    end = week.start;
  }
  return undefined;
}
