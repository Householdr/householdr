import { inHousehold, members, plans, tasks, type Transaction } from '@householdr/db';
import {
  awayThroughout,
  can,
  householdDate,
  occurrenceId,
  oneOffOccurrence,
  planWeek,
  windowDays,
  type Absence,
  type PlanWeek,
} from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { onlyMemberOf } from '../households/household-of-one';
import type { HouseholdContext } from '../households/membership';
import { notifyPlanChanged } from '../notifications/notify';
import { allocateInto } from '../plans/allocate-into';
import { awayIn, planningOf, type Planning } from '../plans/planning';
import { oneOffInput, refusedOneOffFields, type OneOffField } from './one-off-fields';
import { logOneOff } from './stored-one-off';

/**
 * Where a one-off just added is: in a published plan, with who has it, if anyone; in one that isn't
 * published yet, whose draft only heads see (ADR-0006 §2); or nowhere yet.
 */
export type OneOffPlace =
  | { in: 'published'; member: { id: string; name: string } | null }
  | { in: 'later' }
  | { in: 'none' };

type AddOneOffResult =
  | {
      ok: true;
      taskId: string;
      name: string;
      /** The days it can still be done on, both included. */
      days: Absence;
      place: OneOffPlace;
    }
  /** A profile without an account never acts for itself (ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  /** The fields that aren't valid, in the form's order. */
  | { ok: false; error: 'invalid'; fields: OneOffField[] };

/**
 * Adds a one-off task (ADR-0004 §4), by any member with an account, children included (ADR-0006
 * §3, clarification): on its one date, flexible within that date's week, or up to its deadline if
 * it has one, rolling over or lapsing as chosen (ADR-0002 §2, clarification). The activity log
 * names it (ADR-0018 §5, clarification). When the last week it can be in has a plan already, a draft
 * or published, it is allocated into that plan on its own, without touching what is assigned there
 * (ADR-0006 §3); otherwise the drafts still to come place it, in a quiet week or the last one
 * (ADR-0004 §4, clarification).
 */
export async function addOneOff(
  context: HouseholdContext,
  input: unknown,
): Promise<AddOneOffResult> {
  if (!can(context.member, { action: 'oneOff.add' })) return { ok: false, error: 'not-allowed' };
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<AddOneOffResult> => {
    // Locked, as drafting locks it, so a draft being made meanwhile sees it or allocates around it.
    const planning = await planningOf(tx, { lock: true });
    const { calendar } = planning;
    const now = context.clock.now();
    const today = householdDate(now, calendar.timeZone);
    const parsed = v.safeParse(oneOffInput(today), input);
    if (!parsed.success) {
      return { ok: false, error: 'invalid', fields: refusedOneOffFields(parsed.issues) };
    }
    const { name, duration, date, deadline, onMiss } = parsed.output;
    const [task] = await tx
      .insert(tasks)
      .values({
        householdId,
        name,
        duration,
        once: date.toString(),
        deadline: deadline?.toString(),
        addedBy: context.member.id,
        timing: 'flexible',
        onMiss,
      })
      .returning({ id: tasks.id });
    if (!task) throw new Error('No task was written.');
    await logOneOff(tx, context, 'one-off.added', name);
    const own = oneOffOccurrence(date, deadline, calendar);
    const span = windowDays(own.window);
    const days = {
      from: Temporal.PlainDate.compare(span.start, today) < 0 ? today : span.start,
      to: span.end.subtract({ days: 1 }),
    };
    const added = { ok: true as const, taskId: task.id, name, days };
    const plan = await lastPlan(tx, planning, span, today);
    if (plan === 'to come' || plan === undefined) {
      return { ...added, place: { in: plan ? 'later' : 'none' } };
    }
    const change = await allocateInto(
      tx,
      { householdId, planning, plan, now, actor: context.member.id },
      { id: occurrenceId(task.id, date), task: task.id, date, window: own.window },
      { id: task.id, duration },
    );
    if (plan.status === 'draft') return { ...added, place: { in: 'later' } };
    if (!change) return { ...added, place: { in: 'published', member: null } };
    await notifyPlanChanged(tx, householdId, now, context.member.id, {
      week: Temporal.PlainDate.from(plan.weekStart),
      changes: [change],
    });
    const [member] = await tx
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(eq(members.id, change.member));
    if (!member) throw new Error('Who has the task is gone.');
    return { ...added, place: { in: 'published', member } };
  });
}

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
) {
  const only = await onlyMemberOf(tx);
  let { end } = span;
  while (Temporal.PlainDate.compare(end, span.start) > 0) {
    const week = planWeek(end.subtract({ days: 1 }), calendar);
    const [made] = await tx
      .select({
        id: plans.id,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        status: plans.status,
      })
      .from(plans)
      .where(eq(plans.weekStart, week.start.toString()));
    if (made) return made;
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
