import {
  assignments,
  inHousehold,
  occurrences,
  plans,
  scheduleDate,
  tasks,
  unavailabilities,
  type Transaction,
} from '@householdr/db';
import { can, placeOn, suddenUnavailability } from '@householdr/domain';
import { and, asc, eq, gt } from 'drizzle-orm';
import * as v from 'valibot';
import { holdHousehold } from '../households/actor';
import { thisPlanWeek } from '../completions/completion-week';
import { changeLog } from '../households/change-log';
import type { HouseholdContext } from '../households/context';
import { isSinceLastDone, overviewTimes, ownDaysIn } from '../plans/own-days';
import { planningOf, weekInput } from '../plans/planning';
import { releaseReminders } from '../notifications/reminders';
import { reallocateUnavailable } from '../plans/reallocate';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import { memberOf } from './whose';

const id = v.pipe(v.string(), v.uuid());

/** Whose "I can't today" it is (CODE-12). */
const whose = v.object({ member: id });

/**
 * The day it lasts up to (CODE-12), as `YYYY-MM-DD`: nothing else is asked, no reason or detail
 * (ADR-0012 §2).
 */
const until = v.object({ lastDay: weekInput.entries.week });

/** The member's "I can't today" that hasn't ended at `now`, if any. */
const current = (memberId: string, now: Date) =>
  and(eq(unavailabilities.memberId, memberId), gt(unavailabilities.endsAt, now));

type ReportUnavailableResult =
  | { ok: true }
  /** No member with that id in the household. */
  | { ok: false; error: 'not-found' }
  /**
   * The member acting may not report that member: only themselves, and a head for children and
   * profiles without an account (ADR-0005 §3, ADR-0018 §4).
   */
  | { ok: false; error: 'not-allowed' }
  /** Not a day it can last up to: today, or a later day of this plan week. */
  | { ok: false; error: 'invalid' };

/**
 * Says a member can't from now to the end of `lastDay`, "I can't today" (ADR-0005 §2–§3, with its
 * clarification): today, or a later day of this plan week. Said again while it lasts, it moves its
 * end. What they can no longer do in this week's published plan goes to others (§3). Their fair
 * portion of the week shrinks by that time, so it is an absence, not a deficit (ADR-0002 §1). A
 * head acting for a profile without an account is shown in the activity log once the household has
 * started, never until when (ADR-0018 §5); anyone else's own isn't logged.
 */
export async function reportUnavailable(
  context: HouseholdContext,
  input: unknown,
): Promise<ReportUnavailableResult> {
  const target = v.safeParse(whose, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  return inHousehold(
    context.db,
    context.householdId,
    async (tx): Promise<ReportUnavailableResult> => {
      const held = await holdHousehold(tx, context);
      const log = changeLog(tx, context, held);
      const member = await memberOf(tx, target.output.member);
      if (!member) return { ok: false, error: 'not-found' };
      if (!can(held.actor, { action: 'availability.manage', member })) {
        return { ok: false, error: 'not-allowed' };
      }
      const parsed = v.safeParse(until, input);
      if (!parsed.success) return { ok: false, error: 'invalid' };
      const now = context.clock.now();
      const { planning } = held;
      const period = suddenUnavailability(now, parsed.output.lastDay, planning.calendar);
      if (!period) return { ok: false, error: 'invalid' };
      const endsAt = new Date(period.end.epochMilliseconds);
      const moved = await tx
        .update(unavailabilities)
        .set({ endsAt })
        .where(current(member.id, new Date(now.epochMilliseconds)))
        .returning({ id: unavailabilities.id });
      if (moved.length === 0) {
        await tx.insert(unavailabilities).values({
          householdId: context.householdId,
          memberId: member.id,
          startsAt: new Date(now.epochMilliseconds),
          endsAt,
        });
      } else {
        await releaseReminders(tx, member.id, new Date(now.epochMilliseconds));
      }
      await reallocateUnavailable(tx, { planning, now }, member.id, {
        householdId: context.householdId,
        actor: context.member.id,
      });
      if (!member.hasAccount) await log('unavailable.reported', member.id);
      return { ok: true };
    },
  );
}

type EndUnavailableResult =
  /** With what they can still do today, each task once, soonest due first. */
  | { ok: true; today: TaskName[] }
  /** No member with that id, or they can already: it ended, or someone ended it a moment ago. */
  | { ok: false; error: 'not-found' }
  /** Not a member whose availability the member acting manages (ADR-0005 §3, ADR-0018 §4). */
  | { ok: false; error: 'not-allowed' };

/**
 * Says a member can after all (ADR-0005 §3, clarification): their "I can't today" ends now, and
 * counts up to now only. Nothing moved because of it moves back. Their reminders' pushes held by it
 * are due at once (ADR-0014 §4, clarification). Logged as reporting it is. It returns which of their
 * tasks they can still do today (ADR-0005 §3, clarification).
 */
export async function endUnavailable(
  context: HouseholdContext,
  input: unknown,
): Promise<EndUnavailableResult> {
  const target = v.safeParse(whose, input);
  if (!target.success) return { ok: false, error: 'not-found' };
  return inHousehold(context.db, context.householdId, async (tx): Promise<EndUnavailableResult> => {
    const held = await holdHousehold(tx, context);
    const log = changeLog(tx, context, held);
    const member = await memberOf(tx, target.output.member);
    if (!member) return { ok: false, error: 'not-found' };
    if (!can(held.actor, { action: 'availability.manage', member })) {
      return { ok: false, error: 'not-allowed' };
    }
    const at = context.clock.now();
    const now = new Date(at.epochMilliseconds);
    if (!(await endNow(tx, member.id, now))) return { ok: false, error: 'not-found' };
    await releaseReminders(tx, member.id, now);
    if (!member.hasAccount) await log('unavailable.ended', member.id);
    return { ok: true, today: await stillToday(tx, member.id, at) };
  });
}

/**
 * The tasks of member `memberId` in this week's published plan that are open and can still be done
 * between `now` and the end of the day, each once, soonest due first (ADR-0005 §3, clarification):
 * not one that is for a later day, as the plan page shows it (ADR-0046).
 */
async function stillToday(tx: Transaction, memberId: string, now: Temporal.Instant) {
  const { calendar } = await planningOf(tx);
  const { today, ...week } = await thisPlanWeek(tx, now);
  const rows = await tx
    .select({
      task: tasks.id,
      name: tasks.name,
      template: tasks.template,
      timing: tasks.timing,
      onMiss: tasks.onMiss,
      sinceLastDone: isSinceLastDone,
      date: scheduleDate,
      windowStart: assignments.windowStart,
      windowEnd: assignments.windowEnd,
    })
    .from(assignments)
    .innerJoin(plans, eq(plans.id, assignments.planId))
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        eq(assignments.memberId, memberId),
        eq(plans.weekStart, week.start.toString()),
        eq(plans.status, 'published'),
        eq(occurrences.status, 'open'),
        gt(assignments.windowEnd, new Date(now.epochMilliseconds)),
      ),
    )
    .orderBy(asc(assignments.windowEnd), asc(tasks.name), asc(tasks.id));
  const daysOf = await ownDaysIn(tx, week, calendar.timeZone);
  const forToday = rows.filter((row) => {
    const times = overviewTimes(row, week, calendar.timeZone, daysOf);
    return placeOn({ id: row.task, ...times }, today, calendar.timeZone).in !== 'later';
  });
  return [...new Map(forToday.map((row) => [row.task, taskNameOf(row)])).values()];
}

/**
 * Ends the member's current "I can't today" at `now`, or removes it if it starts no earlier, so
 * it never ends before it starts. Returns whether there was one.
 */
async function endNow(tx: Transaction, memberId: string, now: Date) {
  const rows = await tx
    .select({ id: unavailabilities.id, startsAt: unavailabilities.startsAt })
    .from(unavailabilities)
    .where(current(memberId, now));
  for (const row of rows) {
    const which = eq(unavailabilities.id, row.id);
    if (row.startsAt < now) await tx.update(unavailabilities).set({ endsAt: now }).where(which);
    else await tx.delete(unavailabilities).where(which);
  }
  return rows.length > 0;
}
