import {
  absences,
  assignments,
  availabilityPatterns,
  occurrences,
  plans,
  scheduleDate,
  tasks,
  type Transaction,
} from '@householdr/db';
import { householdDate, windowToReallocate, type Absence } from '@householdr/domain';
import { and, asc, eq, gt, inArray, lte } from 'drizzle-orm';
import { ownDaysIn } from '../plans/own-days';
import type { Planning } from '../plans/planning';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import { storedPattern } from './stored-pattern';

// Days away count from the next draft: plans already made stay as they are (ADR-0005 §2). So whoever
// changes them hears which those are.

/** What days away leave as it is in the published plans of weeks not yet over. */
export interface PublishedAround {
  /**
   * The member's open tasks there that they can no longer do on any day they are here, each once,
   * soonest due first, as "I can't today" goes by (ADR-0005 §3, clarification): they stay theirs.
   */
  stays: TaskName[];
}

/** The plans of weeks not over on `today` that touch `days`. */
const touching = (days: Absence, today: Temporal.PlainDate) =>
  and(
    lte(plans.weekStart, days.to.toString()),
    gt(plans.weekEnd, days.from.toString()),
    gt(plans.weekEnd, today.toString()),
  );

/**
 * What a change to the days away `days` leaves as it is at `now`, once stored: the published plans it
 * touches, if any, with what stays with member `memberId`, whose new days away they are. The drafts it
 * touches are marked as made before it, so that their heads can draft them again (ADR-0006 §2). Its
 * caller holds the household's planning lock, as drafting does.
 */
export async function plansAround(
  tx: Transaction,
  { planning, now }: { planning: Planning; now: Temporal.Instant },
  days: Absence,
  memberId?: string,
): Promise<PublishedAround | undefined> {
  const { calendar } = planning;
  const { timeZone } = calendar;
  const touched = touching(days, householdDate(now, timeZone));
  await tx
    .update(plans)
    .set({ awayChanged: true })
    .where(and(eq(plans.status, 'draft'), touched));
  const published = await tx
    .select({ id: plans.id, weekStart: plans.weekStart, weekEnd: plans.weekEnd })
    .from(plans)
    .where(and(eq(plans.status, 'published'), touched))
    .orderBy(asc(plans.weekStart));
  const [first] = published;
  if (!first) return undefined;
  if (memberId === undefined) return { stays: [] };
  const away = await tx
    .select({ from: absences.firstDay, to: absences.lastDay })
    .from(absences)
    .where(eq(absences.memberId, memberId));
  const patterns = await tx
    .select()
    .from(availabilityPatterns)
    .where(eq(availabilityPatterns.memberId, memberId));
  // Whoever adds the days sees the pattern too: the member, or a head for a child or a profile without
  // an account (ADR-0005 §2, clarification).
  const availability = {
    patterns: patterns.map((row) => storedPattern(row, Temporal.PlainDate.from(first.weekStart))),
    absences: away.map(({ from, to }) => ({
      from: Temporal.PlainDate.from(from),
      to: Temporal.PlainDate.from(to),
    })),
    unavailable: [],
  };
  const daysOf = new Map<string, Awaited<ReturnType<typeof ownDaysIn>>>();
  for (const { id, weekStart, weekEnd } of published) {
    const week = {
      start: Temporal.PlainDate.from(weekStart),
      end: Temporal.PlainDate.from(weekEnd),
    };
    daysOf.set(id, await ownDaysIn(tx, week, timeZone));
  }
  const open = await tx
    .select({
      planId: assignments.planId,
      id: tasks.id,
      name: tasks.name,
      template: tasks.template,
      date: scheduleDate,
      windowStart: assignments.windowStart,
      windowEnd: assignments.windowEnd,
    })
    .from(assignments)
    .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
    .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
    .where(
      and(
        inArray(
          assignments.planId,
          published.map(({ id }) => id),
        ),
        eq(assignments.memberId, memberId),
        eq(occurrences.status, 'open'),
      ),
    )
    .orderBy(asc(assignments.windowEnd), asc(tasks.name), asc(tasks.id));
  const zoned = (at: Date) =>
    Temporal.Instant.fromEpochMilliseconds(at.getTime()).toZonedDateTimeISO(timeZone);
  const stays = open.filter((row) => {
    const own = daysOf.get(row.planId)?.({
      task: row.id,
      date: Temporal.PlainDate.from(row.date),
    });
    const window = own ?? { start: zoned(row.windowStart), end: zoned(row.windowEnd) };
    return windowToReallocate(availability, window, now, calendar) !== undefined;
  });
  return { stays: [...new Map(stays.map((row) => [row.id, taskNameOf(row)])).values()] };
}

/**
 * The weeks, not over on `today`, whose draft was made before days away in it changed, soonest first:
 * for heads only, as nobody else sees a draft (ADR-0006 §2). Never whose days.
 */
export async function draftsBefore(tx: Transaction, today: Temporal.PlainDate): Promise<Absence[]> {
  const rows = await tx
    .select({ weekStart: plans.weekStart, weekEnd: plans.weekEnd })
    .from(plans)
    .where(
      and(
        eq(plans.status, 'draft'),
        eq(plans.awayChanged, true),
        gt(plans.weekEnd, today.toString()),
      ),
    )
    .orderBy(asc(plans.weekStart));
  return rows.map(({ weekStart, weekEnd }) => ({
    from: Temporal.PlainDate.from(weekStart),
    to: Temporal.PlainDate.from(weekEnd).subtract({ days: 1 }),
  }));
}
