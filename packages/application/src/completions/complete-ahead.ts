import {
  assignments,
  inHousehold,
  members,
  occurrences,
  plans,
  tasks,
  type Transaction,
  scheduleDate,
} from '@householdr/db';
import {
  can,
  nextAhead,
  occurrenceId,
  type PlannedOccurrence,
  type PlanTask,
} from '@householdr/domain';
import { and, eq, gt, gte, inArray, isNotNull, or } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import type { HouseholdContext } from '../households/context';
import { byShownName, isCurrentMember, type Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import { tasksOf } from '../plans/draft-plan';
import { plansFrom } from '../plans/next-time';
import { awayPeriodsOf, planningOf, type Planning } from '../plans/planning';
import { byName, taskNameOf, type TaskName } from '../tasks/task-name';
import { membersOf, thisPlanWeek } from './completion-week';
import { alreadyDone, recordCompletion } from './record-completion';

// Doing a task ahead (ADR-0002 §4, clarification): its next time, in a later week, is done now.

/** A task's next time, which can be done ahead. */
interface AheadTime {
  task: PlanTask;
  occurrence: PlannedOccurrence;
  /** Whom a published plan gave it to, at what it costs them there. */
  assigned: { member: string; cost: number | null } | undefined;
}

/**
 * The next time of each task after the plan week of `now`, by task, and this week's published plan,
 * which doing one counts in: none without such a plan. A task that is still to do in this week's plan
 * has none, as that goes first. One in a plan made already is the next time as that plan has it.
 */
async function timesAhead(tx: Transaction, planning: Planning, now: Temporal.Instant) {
  const { calendar } = planning;
  const { today, ...week } = await thisPlanWeek(tx, now);
  const [current, ...later] = await plansFrom(tx, today);
  const times = new Map<string, AheadTime>();
  if (current?.plan.status !== 'published' || !current.week.start.equals(week.start)) {
    return { week, planId: undefined, times };
  }
  const planId = current.plan.id;
  const published = new Set(
    later.filter(({ plan }) => plan.status === 'published').map(({ plan }) => plan.id),
  );
  const open = await tx
    .select({
      planId: assignments.planId,
      member: assignments.memberId,
      cost: assignments.cost,
      taskId: occurrences.taskId,
      date: scheduleDate,
      windowStart: occurrences.windowStart,
      windowEnd: occurrences.windowEnd,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .where(
      and(
        eq(occurrences.status, 'open'),
        inArray(assignments.planId, [planId, ...later.map(({ plan }) => plan.id)]),
      ),
    )
    // One can be in two weeks' plans, where it is carried over: then as the first of them has it.
    .orderBy(occurrences.date, plans.weekStart);
  const thisWeeks = new Set(open.filter((row) => row.planId === planId).map((row) => row.taskId));
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(calendar.timeZone);

  // What a plan has or had, or was done, of the weeks still to come.
  const weekEnd = week.end.toZonedDateTime({ timeZone: calendar.timeZone });
  const stored = await tx
    .select({ taskId: occurrences.taskId, date: scheduleDate })
    .from(occurrences)
    .where(
      and(
        // Extra work has none, and is no occurrence of any week.
        isNotNull(occurrences.date),
        or(
          gte(occurrences.date, week.end.toString()),
          gt(occurrences.windowEnd, new Date(weekEnd.epochMilliseconds)),
          // One that floated, done before a change of start day moved the end of its window
          // (ADR-0006 §1): as far back as `nextAhead` looks.
          and(
            eq(occurrences.status, 'done'),
            gte(occurrences.date, week.start.subtract({ years: 1 }).toString()),
          ),
        ),
      ),
    );
  const taken = Map.groupBy(stored, (row) => row.taskId);
  const away = await awayPeriodsOf(tx, { only: await onlyMemberOf(tx) });
  for (const { task } of await tasksOf(tx, calendar.timeZone)) {
    if (thisWeeks.has(task.id)) continue;
    const held = open.find((row) => row.taskId === task.id);
    if (held) {
      const date = Temporal.PlainDate.from(held.date);
      times.set(task.id, {
        task,
        occurrence: {
          id: occurrenceId(task.id, date),
          task: task.id,
          date,
          window: { start: zoned(held.windowStart), end: zoned(held.windowEnd) },
        },
        // Only heads see a draft, so nothing in it is anyone's yet (ADR-0006 §2, clarification).
        assigned:
          held.member !== null && published.has(held.planId)
            ? { member: held.member, cost: held.cost }
            : undefined,
      });
      continue;
    }
    const occurrence = nextAhead(task, {
      week,
      calendar,
      away,
      taken: new Set(taken.get(task.id)?.map((row) => row.date)),
      now,
    });
    if (occurrence) times.set(task.id, { task, occurrence, assigned: undefined });
  }
  return { week, planId, times };
}

type ViewAheadResult =
  | {
      ok: true;
      /** Whether there is a published plan this week, which doing something ahead counts in. */
      planned: boolean;
      /**
       * The tasks with a next time to do ahead, by name, each with its date. One that floats has no day
       * of its own: its date is only when it can begin, so it has the last day it can be done too
       * (ADR-0004 §4).
       */
      tasks: (TaskName & { id: string; date: Temporal.PlainDate; by: Temporal.PlainDate | null })[];
      /** The household's members, by name, who may have done it. */
      members: { id: string; name: string }[];
    }
  /** Only members with an account log completions (ADR-0006 §4, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/** The last day a task that floats can be done on; none for one with a day of its own. */
function lastDayOf({ task: { recurrence }, occurrence: { window } }: AheadTime) {
  if (recurrence.kind !== 'schedule' || recurrence.timing.kind !== 'floating') return null;
  return window.end.subtract({ nanoseconds: 1 }).toPlainDate();
}

/** What the member can mark done ahead of its week (ADR-0002 §4, clarification). */
export async function viewAhead(context: HouseholdContext): Promise<ViewAheadResult> {
  if (!can(context.member, { action: 'completion.log', member: context.member })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx) => {
    const planning = await planningOf(tx);
    const { planId, times } = await timesAhead(tx, planning, context.clock.now());
    const names = await tx
      .select({ id: tasks.id, name: tasks.name, template: tasks.template })
      .from(tasks)
      .where(inArray(tasks.id, [...times.keys()]));
    return {
      ok: true as const,
      planned: planId !== undefined,
      tasks: names
        .flatMap((row) => {
          const time = times.get(row.id);
          if (!time) return [];
          const { date } = time.occurrence;
          return [{ id: row.id, ...taskNameOf(row), date, by: lastDayOf(time) }];
        })
        .toSorted(byName),
      members: await tx
        .select({ id: members.id, name: members.name })
        .from(members)
        .where(isCurrentMember)
        .orderBy(...byShownName()),
    };
  });
}

const id = v.pipe(v.string(), v.uuid());

/** What doing ahead sends (CODE-12): the task, the date they saw, and who did it, by default they. */
const aheadInput = v.object({
  task: id,
  date: v.pipe(v.string(), v.isoDate()),
  doers: v.optional(v.pipe(v.array(id), v.minLength(1), v.maxLength(100))),
});

type CompleteAheadResult =
  | { ok: true; completionId: string }
  /** Not a task and a date, or no one who did it. */
  | { ok: false; error: 'invalid' }
  /** Someone who did it isn't a member of the household. */
  | { ok: false; error: 'not-found' }
  /** Only members with an account log completions (ADR-0006 §4, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' }
  /** That isn't the task's next time any more, or there is no published plan this week. */
  | { ok: false; error: 'not-next' }
  /** The task's rules keep it from these of them, as for a pick-up (ADR-0002 §4, clarifications). */
  | { ok: false; error: 'not-for-them'; members: string[] }
  /** Someone completed it already, as those who did it say (ADR-0019 §6). */
  | { ok: false; error: 'already-done'; doers: Named[] };

/**
 * Completes a task's next time ahead of its week (ADR-0002 §4, clarification). It counts in this
 * week's published plan, for whoever did it, and is no work of its own week any more: a plan not
 * made yet leaves it out, and one that has it shows it done. A published plan's assignee sees in the
 * activity log that someone else did it, as with any pick-up. The same one sent again changes
 * nothing.
 */
export async function completeAhead(
  context: HouseholdContext,
  input: unknown,
): Promise<CompleteAheadResult> {
  const parsed = v.safeParse(aheadInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { task, date } = parsed.output;
  const doerIds = [...new Set(parsed.output.doers ?? [context.member.id])];
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<CompleteAheadResult> => {
    // As drafting and settling lock it, so that neither misses it, and of two at once the second
    // finds it done.
    const { planning, actor } = await holdHousehold(tx, context);
    const doers = await membersOf(tx, doerIds);
    if (doers.length !== doerIds.length) return { ok: false, error: 'not-found' };
    if (!doers.every((member) => can(actor, { action: 'completion.log', member }))) {
      return { ok: false, error: 'not-allowed' };
    }
    const [stored] = await tx
      .select({ id: occurrences.id, status: occurrences.status })
      .from(occurrences)
      .where(and(eq(occurrences.taskId, task), eq(occurrences.date, date)))
      .for('update');
    if (stored?.status === 'done') return alreadyDone(tx, stored.id, actor, doerIds);
    const now = context.clock.now();
    const { week, planId, times } = await timesAhead(tx, planning, now);
    const time = times.get(task);
    if (planId === undefined || time?.occurrence.date.toString() !== date) {
      return { ok: false, error: 'not-next' };
    }
    const occurrence = stored?.id ?? (await store(tx, householdId, time.occurrence));
    const result = await recordCompletion(
      tx,
      { householdId, actor },
      { planning, now, week },
      {
        occurrence: { id: occurrence, taskId: task, duration: time.task.duration },
        planId,
        assigned: time.assigned,
        doers,
        beside: true,
      },
    );
    // Nothing keeps one that nobody did and no plan has.
    if (!result.ok && !stored) await tx.delete(occurrences).where(eq(occurrences.id, occurrence));
    return result;
  });
}

/** Stores `occurrence`, which no plan has yet, with its own window. Gives its row's id. */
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
    .returning({ id: occurrences.id });
  if (!row) throw new Error('No occurrence was written.');
  return row.id;
}
