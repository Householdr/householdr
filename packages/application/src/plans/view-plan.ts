import {
  assignments,
  completionCredits,
  completions,
  households,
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
  pastDay,
  placeOn,
  planTimes,
  planWeek,
  type DayPlace,
  type OverviewTask,
  type Member,
  type PastDay,
  type PlanStatus,
  type Reason,
  type Role,
  type UnassignedCause,
} from '@householdr/domain';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { inPlanWeek } from '../completions/completion-week';
import { isSinceUnlinked } from '../households/account-link';
import { byShownName, named, shownName, type Named } from '../households/former-members';
import { onlyMemberOf } from '../households/household-of-one';
import type { HouseholdContext } from '../households/membership';
import { dueWithin, isForAnyDay, isSinceLastDone, overviewTimes, ownDaysIn } from './own-days';
import { planningOf } from './planning';
import { pendingSwaps, type PendingSwap } from './swaps';
import { byName, taskNameOf, type TaskName } from '../tasks/task-name';

/** How an occurrence was completed, as the member viewing it may see it (ADR-0006 §4). */
export interface PlanCompletion {
  id: string;
  /** The day it was done, in the household's time zone, which every member sees. */
  day: Temporal.PlainDate;
  /** How long ago that day was, never finer than the day (ADR-0008 §6, ADR-0018 §3). */
  when: PastDay;
  /**
   * When exactly, for the members it credits, and for everyone on a task at set times, where the
   * window is the point: anyone else sees the day (ADR-0018 §3).
   */
  at: Temporal.ZonedDateTime | null;
  /** Who did it, by name. */
  doers: Named[];
  /** Who logged it, one of them or someone on their behalf; none if it was its only doer. */
  loggedBy: Named | null;
  /**
   * Whether it waits for a head's approval, for the child who did it and heads who can approve it;
   * for anyone else it is simply done (ADR-0006 §4, ADR-0018 §4).
   */
  waits: boolean;
  /** Whether the member viewing may undo it now: within its plan week (ADR-0006 §4). */
  mayUndo: boolean;
}

/** An occurrence in a plan, as the plan's page shows it. */
interface PlanItem {
  /** Its assignment's id. */
  id: string;
  /** Its occurrence's id, which completing it names. */
  occurrence: string;
  /** Its task's name, as typed, or its template's (ADR-0016 §6). */
  task: TaskName;
  /** Its schedule date. */
  date: Temporal.PlainDate;
  /** When it can be done in this plan, in the household's time zone. */
  window: { start: Temporal.ZonedDateTime; end: Temporal.ZonedDateTime };
  /**
   * Whether its task is done at set times, whose window everyone sees, rather than any time that
   * week (ADR-0004 §4, ADR-0018 §3).
   */
  fixed: boolean;
  /**
   * Whether it can be done any day of this plan's week, so that its date says nothing: without set
   * times and for no days of its own (ADR-0004 §4, ADR-0038 §1), or carried over (ADR-0002 §2).
   */
  anyDay: boolean;
  /**
   * For a task counted from when it was last done that is due after the first day of this plan's week:
   * that day (ADR-0004 §8, clarification). It can be done ahead of it.
   */
  dueOn: Temporal.PlainDate | null;
  /**
   * Where it stands today, as the daily overview counts it (ADR-0046), whether it is done or not: for
   * today, still to do from an earlier day, able to wait until a last day, or for later.
   */
  place: DayPlace;
  /** What that comes from, to tell where it stands on another day. */
  times: OverviewTask;
  /**
   * Whether it is still open though its time is over. Of a task someone has, only at set times, and
   * only for them, or for a head who acts for them: a miss is told to nobody else (ADR-0006 §5). Of
   * one nobody has, for the days it is for too (ADR-0038 §1). It can be done until its week ends all
   * the same (§3).
   */
  over: boolean;
  /**
   * Whether the member viewing may complete it now: still open, in this plan week's published
   * plan (ADR-0006 §4).
   */
  completable: boolean;
  /** Its completion, once it is done. */
  completion: PlanCompletion | null;
  /**
   * Whether the member viewing may move it to someone: a head, while it is open, in a draft or a
   * published plan whose week isn't over (ADR-0006 §2–§3).
   */
  movable: boolean;
  /** Its assignment's version, which moving it is done from (ADR-0019 §5). */
  version: number;
  /**
   * Whether the member viewing may offer it in a swap: open, in a published plan whose week isn't
   * over, and theirs, or a profile's they act for as a head (ADR-0002 §5, clarification).
   */
  swappable: boolean;
}

/** An occurrence given to a member, and why (ADR-0001 §7). */
export interface PlannedAssignment extends PlanItem {
  /**
   * The points it costs the member viewing it, for their own only: another's cost would tell how
   * hard they find the task, which only they see (ADR-0003 §5). None for one carried over that
   * was done in its own week after all, which is no longer this week's work (ADR-0002 §2), nor in
   * a plan drafted before another account was unlinked from them (ADR-0030 §3).
   */
  cost: number | null;
  reason: Reason;
}

/** An occurrence nobody has, and why, which heads see (ADR-0001 §7, clarification). */
export interface UnassignedOccurrence extends PlanItem {
  cause: UnassignedCause;
}

/** A member's part of a plan. */
export interface MemberPlan {
  id: string;
  name: string;
  role: Role;
  /** Whether the member viewing acts for them, as a head does for a profile without an account. */
  actsFor: boolean;
  /** In the order they can be done. */
  assignments: PlannedAssignment[];
}

/** A plan week's plan, as a member sees it. */
export interface WeekPlan {
  /** Its first day, and the day after its last. */
  start: Temporal.PlainDate;
  end: Temporal.PlainDate;
  status: PlanStatus;
  /** What publishing it early is done from (ADR-0019 §5). */
  version: number;
  /**
   * When a draft is published, unless a head does it earlier (ADR-0006 §2); none once it is, nor
   * for the draft of a week begun already, such as the one a household started in, which only a
   * head publishes (ADR-0007 §3).
   */
  publishAt: Temporal.ZonedDateTime | null;
  /** The member viewing it, then everyone else: heads, adults and children, each by name. */
  members: MemberPlan[];
  /** What nobody has: for heads; empty for anyone else, and in a household of one. */
  unassigned: UnassignedOccurrence[];
  /**
   * For heads, while it is a draft: the members who joined after it was drafted, so it gives them
   * nothing, and drafting it again would (ADR-0002 §1, clarification). Empty for anyone else.
   */
  joinedSince: { id: string; name: string }[];
  /**
   * Whether days away in its week changed after it was drafted, for heads in a draft: never whose
   * (ADR-0005 §2). Drafting it again goes by them.
   */
  awayChanged: boolean;
  /**
   * Whether the member viewing joined after it was drafted, once it is published: their first plan
   * is the next one made (ADR-0005 §4).
   */
  youJoinedSince: boolean;
  /**
   * What was done in this week without being in its plan, a task of a later week done ahead or
   * extra work, the latest day first (ADR-0002 §4, clarification).
   */
  alsoDone: AlsoDone[];
}

/** Something done that the week's plan doesn't have. */
interface AlsoDone {
  occurrence: string;
  task: TaskName;
  /** The day it was planned for; none for extra work. */
  date: Temporal.PlainDate | null;
  completion: PlanCompletion;
}

type ViewPlanResult =
  | {
      ok: true;
      /** The household's name, and the time zone its times are in. */
      household: string;
      timeZone: string;
      /** When the household's next day begins, and with it a week at times: this is older then. */
      nextDay: Temporal.ZonedDateTime;

      /** The plans of this plan week and the next that the member viewing may see. */
      thisWeek: WeekPlan | null;
      nextWeek: WeekPlan | null;
      /** Whether they see drafts, and may publish one early: heads with two factors. */
      mayPublish: boolean;
      /** The swaps waiting for an answer that they are in, or may act in (ADR-0002 §5). */
      swaps: PendingSwap[];
      /**
       * Whether they may add a one-off task for this week from the plan: every member with an
       * account (ADR-0006 §3, clarification).
       */
      mayAddOneOffs: boolean;
    }
  | { ok: false; error: 'not-allowed' };

/** What says when a plan has it. */
export type PlannedFor = Pick<PlanItem, 'fixed' | 'window' | 'date' | 'anyDay' | 'dueOn'>;

/** From when it is for in its week: its time, or else its day. */
const from = ({ fixed, window, date }: PlannedFor) =>
  fixed ? window.start : date.toZonedDateTime({ timeZone: window.start.timeZoneId });

/** Whether it is for no day in particular: not one that is due on a day of its week. */
const isLoose = ({ anyDay, dueOn }: PlannedFor) => anyDay && !dueOn;

/** The order a plan's tasks come in: what any day will do first, then each at its day and time. */
export const byWhen = (a: PlannedFor, b: PlannedFor) =>
  Number(isLoose(b)) - Number(isLoose(a)) ||
  (isLoose(a) ? 0 : Temporal.ZonedDateTime.compare(from(a), from(b)));

const roleOrder: Record<Role, number> = { head: 0, adult: 1, child: 2 };

/**
 * The plans of this plan week and the next, as the member viewing them may see them (ADR-0006 §2,
 * clarification): published ones for every member, and drafts for heads only, who also see what
 * nobody has and why. Every assignment says why it went to its member (ADR-0007 §5).
 */
export async function viewPlan(context: HouseholdContext): Promise<ViewPlanResult> {
  if (!can(context.member, { action: 'household.view' })) {
    return { ok: false, error: 'not-allowed' };
  }
  const mayPublish = can(context.member, { action: 'plan.draft' });
  return inHousehold(context.db, context.householdId, async (tx) => {
    const { calendar, timings } = await planningOf(tx);
    // In a household of one, what nobody has is its member's to do (ADR-0036 §2).
    const only = await onlyMemberOf(tx);
    const { timeZone } = calendar;
    const [household] = await tx.select({ name: households.name }).from(households);
    if (!household) throw new Error('The household of a member is gone.');
    const today = context.clock.now().toZonedDateTimeISO(timeZone).toPlainDate();
    const current = planWeek(today, calendar);
    const next = planWeek(current.end, calendar);
    const found = await tx
      .select({
        id: plans.id,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        status: plans.status,
        version: plans.version,
        draftedAt: plans.draftedAt,
        awayChanged: plans.awayChanged,
      })
      .from(plans)
      .where(inArray(plans.weekStart, [current.start.toString(), next.start.toString()]));
    // Only heads see a draft until it is published (ADR-0006 §2, clarification).
    const visible = found.filter((plan) => plan.status === 'published' || mayPublish);
    const people = await tx
      .select({
        id: members.id,
        name: members.name,
        role: members.role,
        accountId: members.accountId,
        joinedAt: members.joinedAt,
        shownName: shownName(),
        leftAt: members.leftAt,
        unlinkedAt: members.unlinkedAt,
      })
      .from(members);
    // Whoever looks at the plan finds their own tasks first.
    const others = (id: string) => Number(id !== context.member.id);
    people.sort(
      (a, b) =>
        others(a.id) - others(b.id) ||
        roleOrder[a.role] - roleOrder[b.role] ||
        a.name.localeCompare(b.name),
    );
    const items =
      visible.length === 0
        ? []
        : await tx
            .select({
              id: assignments.id,
              planId: assignments.planId,
              memberId: assignments.memberId,
              cost: assignments.cost,
              reason: assignments.reason,
              cause: assignments.unassignedCause,
              version: assignments.version,
              windowStart: assignments.windowStart,
              windowEnd: assignments.windowEnd,
              occurrence: occurrences.id,
              task: occurrences.taskId,
              status: occurrences.status,
              date: scheduleDate,
              name: tasks.name,
              template: tasks.template,
              timing: tasks.timing,
              onMiss: tasks.onMiss,
              sinceLastDone: isSinceLastDone,
            })
            .from(assignments)
            .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
            .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
            .where(
              inArray(
                assignments.planId,
                visible.map((plan) => plan.id),
              ),
            );
    const zoned = (at: Date) =>
      Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
    const thisWeeks = visible.find((plan) => plan.weekStart === current.start.toString());
    const beside = thisWeeks ? await doneBeside(tx, thisWeeks.id) : [];
    const completed = await completionsOf(tx, [
      ...items.filter((row) => row.status === 'done').map((row) => row.occurrence),
      ...beside.map((row) => row.occurrence),
    ]);
    const byId = new Map(people.map((person) => [person.id, person]));
    // Completions name members of the household only, whose profiles their keys keep.
    const personOf = (id: string) => {
      const person = byId.get(id);
      if (!person) throw new Error('A completion names a member who is gone.');
      return person;
    };
    const nameOf = (id: string) => named({ id, name: personOf(id).shownName });
    // As permissions see them: their own second factor plays no part in who sees what.
    const asMember = (id: string): Member => {
      const { role, accountId } = personOf(id);
      return { id, role, hasAccount: accountId !== null, twoFactor: false };
    };
    const completionOf = (occurrence: string, fixed: boolean): PlanCompletion | null => {
      const done = completed.get(occurrence);
      if (!done) return null;
      const at = zoned(done.at);
      const credited = done.doers.map(asMember);
      const { loggedBy } = done;
      const day = at.toPlainDate();
      return {
        id: done.id,
        day,
        when: pastDay(day, today, calendar),
        at:
          fixed ||
          credited.some(
            (member) =>
              can(context.member, { action: 'exactTimes.view', member }) &&
              isSinceUnlinked(done.at, personOf(member.id).unlinkedAt),
          )
            ? at
            : null,
        doers: done.doers.map(nameOf),
        loggedBy: done.doers.every((id) => id === loggedBy) ? null : nameOf(loggedBy),
        waits: done.waiting.some(
          (id) =>
            id === context.member.id ||
            can(context.member, { action: 'completion.approve', member: asMember(id) }),
        ),
        mayUndo: can(context.member, {
          action: 'completion.undo',
          loggedBy,
          credited: done.doers,
          inPlanWeek: inPlanWeek(done, today),
        }),
      };
    };
    // Only this plan week's published plan is done from (ADR-0006 §4).
    const mayLog = can(context.member, { action: 'completion.log', member: context.member });
    const mayReassign = can(context.member, { action: 'plan.reassign' });
    // Done before the plan's week began: carried over from an earlier week and done there (ADR-0002
    // §2, clarifications), or done ahead (§4). It shows as done, but isn't this week's work.
    const doneBefore = (row: (typeof items)[number], plan: (typeof visible)[number]) => {
      const done = completed.get(row.occurrence);
      return done !== undefined && done.weekStart < plan.weekStart;
    };
    const daysOf = new Map<string, Awaited<ReturnType<typeof ownDaysIn>>>();
    const weekOf = (plan: (typeof visible)[number]) => ({
      start: Temporal.PlainDate.from(plan.weekStart),
      end: Temporal.PlainDate.from(plan.weekEnd),
    });
    for (const plan of visible) {
      daysOf.set(plan.id, await ownDaysIn(tx, weekOf(plan), timeZone));
    }
    const now = context.clock.now();
    /** When `row` can be done in `plan`: any day of it, today, or no more. */
    const timeOf = (row: (typeof items)[number], plan: (typeof visible)[number]) => {
      const week = weekOf(plan);
      const own = daysOf.get(plan.id) ?? (() => undefined);
      const fixed = row.timing === 'fixed';
      const anyDay = isForAnyDay(row, week, timeZone, own);
      const date = Temporal.PlainDate.from(row.date);
      const window = {
        start: zoned(row.windowStart).toInstant(),
        end: zoned(row.windowEnd).toInstant(),
      };
      const end = own({ task: row.task, date })?.end.toInstant() ?? window.end;
      const counted = { id: row.id, ...overviewTimes(row, week, timeZone, own) };
      const member = row.memberId ?? only;
      const mayKnow =
        member === undefined ||
        (fixed &&
          (member === context.member.id ||
            can(context.member, { action: 'swaps.act', member: asMember(member) })));
      return {
        anyDay,
        dueOn: dueWithin(row.sinceLastDone, date, week),
        place: placeOn(counted, today, timeZone),
        times: counted,
        over: row.status === 'open' && mayKnow && Temporal.Instant.compare(end, now) <= 0,
      };
    };
    const item = (row: (typeof items)[number], plan: (typeof visible)[number]): PlanItem => ({
      ...timeOf(row, plan),
      id: row.id,
      occurrence: row.occurrence,
      task: taskNameOf(row),
      date: Temporal.PlainDate.from(row.date),
      window: { start: zoned(row.windowStart), end: zoned(row.windowEnd) },
      fixed: row.timing === 'fixed',
      completable:
        mayLog &&
        row.status === 'open' &&
        plan.status === 'published' &&
        plan.weekStart === current.start.toString(),
      completion:
        row.status === 'done'
          ? completionOf(row.occurrence, row.timing === 'fixed' && !doneBefore(row, plan))
          : null,
      movable:
        row.status === 'open' &&
        (plan.status === 'draft'
          ? mayPublish
          : mayReassign &&
            Temporal.PlainDate.compare(today, Temporal.PlainDate.from(plan.weekEnd)) < 0),
      version: row.version,
      swappable:
        row.status === 'open' &&
        row.memberId !== null &&
        plan.status === 'published' &&
        Temporal.PlainDate.compare(today, Temporal.PlainDate.from(plan.weekEnd)) < 0 &&
        can(context.member, { action: 'swaps.act', member: asMember(row.memberId) }),
    });
    const inOrder = (a: PlanItem, b: PlanItem) =>
      byWhen(a, b) || byName({ ...a.task, id: a.id }, { ...b.task, id: b.id });

    const weekPlan = (start: Temporal.PlainDate): WeekPlan | null => {
      const plan = visible.find((p) => p.weekStart === start.toString());
      if (!plan) return null;
      const own = items.filter((row) => row.planId === plan.id);
      const end = Temporal.PlainDate.from(plan.weekEnd);
      const ownPoints = isSinceUnlinked(plan.draftedAt, personOf(context.member.id).unlinkedAt);
      return {
        start,
        end,
        status: plan.status,
        version: plan.version,
        publishAt:
          plan.status === 'draft' && Temporal.PlainDate.compare(today, start) < 0
            ? planTimes({ start, end }, calendar, timings).publish.toZonedDateTimeISO(timeZone)
            : null,
        // A former member has no place in any plan (ADR-0005 §4, clarification).
        members: people
          .filter((person) => person.leftAt === null)
          .map(({ id, name, role }) => ({
            id,
            name,
            role,
            actsFor:
              id !== context.member.id &&
              can(context.member, { action: 'swaps.act', member: asMember(id) }),
            assignments: own
              .filter((row) => (row.memberId ?? only) === id)
              .map((row) => {
                const reason = row.memberId === null ? 'only eligible member' : row.reason;
                if (reason === null) throw new Error('An assignment without a reason.');
                return {
                  ...item(row, plan),
                  cost:
                    id === context.member.id && ownPoints && !doneBefore(row, plan)
                      ? row.cost
                      : null,
                  reason,
                };
              })
              .sort(inOrder),
          })),
        unassigned:
          mayPublish && only === undefined
            ? own
                .flatMap((row) =>
                  row.cause === null ? [] : [{ ...item(row, plan), cause: row.cause }],
                )
                .sort(inOrder)
            : [],
        joinedSince:
          mayPublish && plan.status === 'draft'
            ? people
                .filter((person) => person.leftAt === null && person.joinedAt > plan.draftedAt)
                .map(({ id, name }) => ({ id, name }))
            : [],
        awayChanged: mayPublish && plan.status === 'draft' && plan.awayChanged,
        youJoinedSince:
          plan.status === 'published' && personOf(context.member.id).joinedAt > plan.draftedAt,
        alsoDone:
          plan !== thisWeeks
            ? []
            : beside.flatMap((row) => {
                const completion = completionOf(row.occurrence, false);
                if (!completion) return [];
                const { occurrence, date } = row;
                return [
                  {
                    occurrence,
                    task: taskNameOf(row),
                    date: date === null ? null : Temporal.PlainDate.from(date),
                    // The day is all that is told of it, whatever the task.
                    completion: { ...completion, at: null },
                  },
                ];
              }),
      };
    };
    return {
      ok: true as const,
      household: household.name,
      timeZone,
      nextDay: today.add({ days: 1 }).toZonedDateTime({ timeZone }),
      thisWeek: weekPlan(current.start),
      nextWeek: weekPlan(next.start),
      mayPublish,
      swaps: await pendingSwaps(tx, context.member, today),
      mayAddOneOffs: can(context.member, { action: 'oneOff.add' }),
    };
  });
}

/** What was done in plan `planId`'s week that the plan doesn't have, the latest first (ADR-0002 §4). */
const doneBeside = (tx: Transaction, planId: string) =>
  tx
    .select({
      occurrence: occurrences.id,
      date: occurrences.date,
      name: tasks.name,
      template: tasks.template,
    })
    .from(completions)
    .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .leftJoin(
      assignments,
      and(eq(assignments.occurrenceId, occurrences.id), eq(assignments.planId, planId)),
    )
    .where(and(eq(completions.planId, planId), isNull(assignments.id)))
    .orderBy(desc(completions.at), completions.id);

/**
 * The completions of `occurrenceIds`, by occurrence: when, who logged it, whom it credits by id,
 * and the days of the plan week it was done in.
 */
async function completionsOf(tx: Transaction, occurrenceIds: string[]) {
  if (occurrenceIds.length === 0) return new Map<string, Completed>();
  const rows = await tx
    .select({
      id: completions.id,
      occurrence: completions.occurrenceId,
      at: completions.at,
      loggedBy: completions.loggedBy,
      weekStart: plans.weekStart,
      weekEnd: plans.weekEnd,
    })
    .from(completions)
    .innerJoin(plans, eq(plans.id, completions.planId))
    .where(inArray(completions.occurrenceId, occurrenceIds));
  const credits = await tx
    .select({
      completion: completionCredits.completionId,
      member: completionCredits.memberId,
      approval: completionCredits.approval,
    })
    .from(completionCredits)
    .innerJoin(members, eq(members.id, completionCredits.memberId))
    .where(
      inArray(
        completionCredits.completionId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(...byShownName());
  return new Map(
    rows.map((row): [string, Completed] => {
      const own = credits.filter((credit) => credit.completion === row.id);
      const waiting = own.filter((credit) => credit.approval === 'pending');
      return [
        row.occurrence,
        { ...row, doers: own.map((c) => c.member), waiting: waiting.map((c) => c.member) },
      ];
    }),
  );
}

/** A completion as `completionsOf` reads it. */
interface Completed {
  id: string;
  at: Date;
  loggedBy: string;
  /** Whom it credits, by id, by name. */
  doers: string[];
  /** Those of them for whom it waits for approval, by id. */
  waiting: string[];
  /** The plan week it was done in, as `YYYY-MM-DD`. */
  weekStart: string;
  weekEnd: string;
}
