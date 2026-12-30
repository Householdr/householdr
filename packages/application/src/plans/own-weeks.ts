import {
  accountHouseholds,
  inHousehold,
  occurrences,
  scheduleDate,
  type Database,
  type OccurrenceStatus,
} from '@householdr/db';
import type { Member, Window } from '@householdr/domain';
import { inArray } from 'drizzle-orm';
import type { HouseholdContext, HouseholdsContext } from '../households/context';
import { householdAccess } from '../households/membership';
import type { Clock } from '../ports';
import { ownDaysIn } from './own-days';
import { viewPlan, type PlannedAssignment, type WeekPlan } from './view-plan';

// Someone's own tasks outside the app: in their calendar (ADR-0041) and in their own tools (ADR-0025).

/** A task of theirs in a published week. */
export interface OwnAssignment extends PlannedAssignment {
  status: OccurrenceStatus;
  /** The days it is for, if its task comes several times that week (ADR-0038 §1). */
  days: Window | null;
}

/** A published week, with the tasks the member has in it. */
export interface OwnWeek {
  week: WeekPlan;
  own: OwnAssignment[];
}

/** A household someone is in, and what they have to do there. */
export interface OwnHousehold {
  householdId: string;
  name: string;
  timeZone: string;
  member: Member;
  weeks: OwnWeek[];
}

/**
 * The account's own tasks, as the plan page shows them, in the published plans of this week and the
 * next, in each household they are in. One that closed or is paused isn't there, nor one they are a
 * child in, unless it is `forChildren` too, as what stays in the app is (ADR-0050 §1). This isn't
 * using the account or opening a household.
 */
export async function ownWeeks(
  context: HouseholdsContext & { clock: Clock },
  accountId: string,
  { forChildren = false }: { forChildren?: boolean } = {},
): Promise<OwnHousehold[]> {
  const { db } = context;
  const found = [];
  for (const householdId of await accountHouseholds(db, accountId)) {
    const member = await householdAccess(context, accountId, householdId, { opens: false });
    // It closed, or they became a child in it, since it was looked at.
    if (!member || member === 'paused') continue;
    if (member.role === 'child' && !forChildren) continue;
    const household: HouseholdContext = { ...context, householdId, member };
    const seen = await viewPlan(household);
    if (!seen.ok) continue;
    const weeks = [];
    for (const week of [seen.thisWeek, seen.nextWeek]) {
      // Heads see drafts on the page too, but they aren't for outside it.
      if (week?.status !== 'published') continue;
      const own = week.members.find(({ id }) => id === member.id)?.assignments ?? [];
      weeks.push({ week, own: await withDays(db, householdId, week, own, seen.timeZone) });
    }
    const { household: name, timeZone } = seen;
    found.push({ householdId, name, timeZone, member, weeks });
  }
  return found;
}

/** `own` in `week`, each with its status and its days. */
async function withDays(
  db: Database,
  householdId: string,
  week: WeekPlan,
  own: PlannedAssignment[],
  timeZone: string,
): Promise<OwnAssignment[]> {
  return inHousehold(db, householdId, async (tx) => {
    const daysOf = await ownDaysIn(tx, week, timeZone);
    const rows = await tx
      .select({
        id: occurrences.id,
        task: occurrences.taskId,
        date: scheduleDate,
        status: occurrences.status,
      })
      .from(occurrences)
      .where(
        inArray(
          occurrences.id,
          own.map(({ occurrence }) => occurrence),
        ),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));
    return own.flatMap((assignment) => {
      const row = byId.get(assignment.occurrence);
      if (!row) return [];
      const days = daysOf({ task: row.task, date: Temporal.PlainDate.from(row.date) }) ?? null;
      return [{ ...assignment, status: row.status, days }];
    });
  });
}

/** When a task can be done: at set times, or on days, from `start` until the day before `end`. */
export type When =
  | { kind: 'times'; start: Temporal.ZonedDateTime; end: Temporal.ZonedDateTime }
  | { kind: 'days'; start: Temporal.PlainDate; end: Temporal.PlainDate };

/**
 * When it can be done. One at set times that was carried over from an earlier week can be done all of
 * this one, so it has days too. One counted from when it was last done has those from when it is due
 * (ADR-0004 §8, clarification).
 */
export function whenOf(assignment: OwnAssignment, week: WeekPlan): When {
  const { fixed, window, days, dueOn } = assignment;
  const { start, end } = days ?? window;
  if (fixed && !isAnyTime(assignment, week)) return { kind: 'times', start, end };
  return { kind: 'days', ...daysOf(start, end), ...(dueOn && { start: dueOn }) };
}

/**
 * Whether it can be done until the week ends: not on days of its own, and not at set times, unless it
 * was carried over from an earlier week and has all of this one, nor a one-off due before then. Nor is
 * one counted from when it was last done that is due later than the week begins (ADR-0004 §8,
 * clarification).
 */
export function isAnyTime(
  { fixed, window, days, dueOn }: Pick<OwnAssignment, 'fixed' | 'window' | 'days' | 'dueOn'>,
  week: WeekPlan,
) {
  if (days || dueOn) return false;
  const { start, end } = daysOf(window.start, window.end);
  const untilItEnds = Temporal.PlainDate.compare(end, week.end) >= 0;
  return untilItEnds && (!fixed || Temporal.PlainDate.compare(start, week.start) <= 0);
}

/** The days a window has a part in, and the day after the last. */
function daysOf(start: Temporal.ZonedDateTime, end: Temporal.ZonedDateTime) {
  return {
    start: start.toPlainDate(),
    end: end.subtract({ nanoseconds: 1 }).toPlainDate().add({ days: 1 }),
  };
}
