import { inHousehold, members, occurrences, plans, tasks, type Transaction } from '@householdr/db';
import { can } from '@householdr/domain';
import { and, eq, isNotNull } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/context';
import { byShownName, isCurrentMember, type Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { byName, taskNameOf, type NamedTask } from '../tasks/task-name';
import { membersOf, thisPlanWeek } from './completion-week';
import { alreadyDone, recordCompletion } from './record-completion';

// Extra work: a task done once more than any plan has it (ADR-0002 §4, clarification).

/**
 * The tasks extra work can be on: those with dates of their own. One counted from when it was last
 * done is done ahead instead, which resets its clock, and a one-off task is done once.
 */
const canBeExtra = and(isNotNull(tasks.scheduleId), eq(tasks.removed, false));

/** This week's published plan, in which extra work counts, by its id. */
async function publishedPlan(tx: Transaction, weekStart: Temporal.PlainDate) {
  const [plan] = await tx
    .select({ id: plans.id })
    .from(plans)
    .where(and(eq(plans.weekStart, weekStart.toString()), eq(plans.status, 'published')));
  return plan?.id;
}

type ViewExtraResult =
  | {
      ok: true;
      /** Whether there is a published plan this week, which extra work counts in. */
      planned: boolean;
      /** The tasks it can be on, by name. */
      tasks: NamedTask[];
      /** The household's members, by name, who may have done it. */
      members: { id: string; name: string }[];
    }
  /** Only members with an account log completions (ADR-0006 §4, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/** What the member can log extra work on (ADR-0002 §4, clarification). */
export async function viewExtra(context: HouseholdContext): Promise<ViewExtraResult> {
  if (!can(context.member, { action: 'completion.log', member: context.member })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const week = await thisPlanWeek(tx, context.clock.now());
    const rows = await tx
      .select({ id: tasks.id, name: tasks.name, template: tasks.template })
      .from(tasks)
      .where(canBeExtra);
    return {
      ok: true as const,
      planned: (await publishedPlan(tx, week.start)) !== undefined,
      tasks: rows.map((row): NamedTask => ({ id: row.id, ...taskNameOf(row) })).toSorted(byName),
      members: await tx
        .select({ id: members.id, name: members.name })
        .from(members)
        .where(isCurrentMember)
        .orderBy(...byShownName()),
    };
  });
}

const id = v.pipe(v.string(), v.uuid());

/**
 * What logging extra work sends (CODE-12): an id for it, made when the form was opened, so the same
 * form sent twice logs it once; the task; and who did it, by default they.
 */
const extraInput = v.object({
  id,
  task: id,
  doers: v.optional(v.pipe(v.array(id), v.minLength(1), v.maxLength(100))),
});

type LogExtraResult =
  | { ok: true; completionId: string }
  /** Not an id, a task, or no one who did it. */
  | { ok: false; error: 'invalid' }
  /** Someone who did it isn't a member of the household. */
  | { ok: false; error: 'not-found' }
  /** Only members with an account log completions (ADR-0006 §4), and not in a household of one. */
  | { ok: false; error: 'not-allowed' }
  /** The task takes no extra work, or is gone, or there is no published plan this week. */
  | { ok: false; error: 'not-offered' }
  /** The task's rules keep it from these of them, as for a pick-up (ADR-0002 §4, clarifications). */
  | { ok: false; error: 'not-for-them'; members: string[] }
  /** The same form logged it already for others, as those who did it say. */
  | { ok: false; error: 'already-done'; doers: Named[] };

/**
 * Logs extra work on a task (ADR-0002 §4, clarification): done now, it counts in this week's
 * published plan at the own cost of whoever did it, and changes nothing of what is planned. In a
 * household of one it would count towards nothing, so it isn't there (ADR-0036 §2).
 */
export async function logExtra(context: HouseholdContext, input: unknown): Promise<LogExtraResult> {
  const parsed = v.safeParse(extraInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { id: extra, task } = parsed.output;
  const doerIds = [...new Set(parsed.output.doers ?? [context.member.id])];
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<LogExtraResult> => {
    // As settling locks it, so that a week never settles without what is being done in it.
    const { planning, actor } = await holdHousehold(tx, context);
    if ((await onlyMemberOf(tx)) !== undefined) {
      return { ok: false, error: 'not-allowed' };
    }
    const doers = await membersOf(tx, doerIds);
    if (doers.length !== doerIds.length) return { ok: false, error: 'not-found' };
    if (!doers.every((member) => can(actor, { action: 'completion.log', member }))) {
      return { ok: false, error: 'not-allowed' };
    }
    const [stored] = await tx
      .select({ taskId: occurrences.taskId, date: occurrences.date })
      .from(occurrences)
      .where(eq(occurrences.id, extra));
    if (stored) {
      return stored.date === null && stored.taskId === task
        ? alreadyDone(tx, extra, actor, doerIds)
        : { ok: false, error: 'invalid' };
    }
    const [found] = await tx
      .select({ duration: tasks.duration })
      .from(tasks)
      .where(and(eq(tasks.id, task), canBeExtra));
    const now = context.clock.now();
    const { today, ...week } = await thisPlanWeek(tx, now);
    const planId = await publishedPlan(tx, week.start);
    if (!found || planId === undefined) return { ok: false, error: 'not-offered' };

    const { timeZone } = planning.calendar;
    const midnight = (day: Temporal.PlainDate) =>
      new Date(day.toZonedDateTime({ timeZone }).epochMilliseconds);
    const [added] = await tx
      .insert(occurrences)
      .values({
        id: extra,
        householdId,
        taskId: task,
        windowStart: midnight(today),
        windowEnd: midnight(today.add({ days: 1 })),
        status: 'done',
      })
      .onConflictDoNothing({ target: occurrences.id })
      .returning({ id: occurrences.id });
    // Another household's: this one never made such a form.
    if (!added) return { ok: false, error: 'invalid' };
    const result = await recordCompletion(
      tx,
      { householdId, actor },
      { planning, now, week },
      {
        occurrence: { id: extra, taskId: task, duration: found.duration },
        planId,
        assigned: undefined,
        doers,
        beside: true,
      },
    );
    if (!result.ok) await tx.delete(occurrences).where(eq(occurrences.id, extra));
    return result;
  });
}
