import {
  completionCredits,
  completions,
  inHousehold,
  members,
  occurrences,
  plans,
  tasks,
} from '@householdr/db';
import { can, householdDate, pastDay, type PastDay } from '@householdr/domain';
import { and, asc, eq, exists, inArray } from 'drizzle-orm';
import type { HouseholdContext } from '../households/context';
import {
  byShownName,
  isCurrentMember,
  named,
  shownName,
  type Named,
} from '../households/former-members';
import { planningOf } from '../plans/planning';
import { taskNameOf, type TaskName } from '../tasks/task-name';
import { inPlanWeek } from './completion-week';

/** What a child did that waits for a head's approval. */
interface WaitingCompletion {
  /** The completion's id, which approving and undoing it name. */
  id: string;
  task: TaskName;
  /** The day it was done, in the household's time zone, never the time (ADR-0018 §3). */
  day: Temporal.PlainDate;
  /** How long ago that day was, never finer than the day (ADR-0008 §6). */
  when: PastDay;
  /** Everyone who did it, by name. */
  doers: Named[];
  /** Whether it can be undone: within its plan week (ADR-0006 §4). */
  mayUndo: boolean;
}

type ViewApprovalsResult =
  | {
      ok: true;
      /** The household's children, by name, and whether a head approves what each does. */
      children: { id: string; name: string; needsApproval: boolean }[];
      /** Everything that waits, oldest first. */
      waiting: WaitingCompletion[];
    }
  /** The household hasn't started: nothing is done before. */
  | { ok: false; error: 'not-found' }
  /** Only a head with two factors (ADR-0006 §4). */
  | { ok: false; error: 'not-allowed' };

/**
 * Which children's completions a head approves, and everything that waits for that now, for a head
 * who can approve it (ADR-0006 §4, clarifications). It names no points: what a task costs a child
 * tells how hard they find it, which only they see (ADR-0003 §5).
 */
export async function viewApprovals(context: HouseholdContext): Promise<ViewApprovalsResult> {
  // A head's powers over a child, whichever child it is.
  const child = { id: '', role: 'child', hasAccount: false, twoFactor: false } as const;
  if (!can(context.member, { action: 'completion.approve', member: child })) {
    return { ok: false, error: 'not-allowed' };
  }
  return inHousehold(context.db, context.householdId, async (tx): Promise<ViewApprovalsResult> => {
    const { calendar, firstWeek } = await planningOf(tx);
    if (!firstWeek) return { ok: false, error: 'not-found' };
    const today = householdDate(context.clock.now(), calendar.timeZone);
    const children = await tx
      .select({ id: members.id, name: members.name, needsApproval: members.needsApproval })
      .from(members)
      .where(and(eq(members.role, 'child'), isCurrentMember))
      .orderBy(...byShownName());
    const rows = await tx
      .select({
        id: completions.id,
        at: completions.at,
        loggedBy: completions.loggedBy,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
        name: tasks.name,
        template: tasks.template,
      })
      .from(completions)
      .innerJoin(plans, eq(plans.id, completions.planId))
      .innerJoin(occurrences, eq(occurrences.id, completions.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(
        exists(
          tx
            .select({ id: completionCredits.id })
            .from(completionCredits)
            .where(
              and(
                eq(completionCredits.completionId, completions.id),
                eq(completionCredits.approval, 'pending'),
              ),
            ),
        ),
      )
      .orderBy(asc(completions.at), asc(completions.id));
    const credits =
      rows.length === 0
        ? []
        : await tx
            .select({
              completion: completionCredits.completionId,
              id: members.id,
              name: shownName(),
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
    return {
      ok: true,
      children,
      waiting: rows.map((row) => {
        const at = Temporal.Instant.fromEpochMilliseconds(row.at.getTime());
        const day = householdDate(at, calendar.timeZone);
        const doers = credits.filter((credit) => credit.completion === row.id);
        return {
          id: row.id,
          task: taskNameOf(row),
          day,
          when: pastDay(day, today, calendar),
          doers: doers.map(named),
          mayUndo: can(context.member, {
            action: 'completion.undo',
            loggedBy: row.loggedBy,
            credited: doers.map((doer) => doer.id),
            inPlanWeek: inPlanWeek(row, today),
          }),
        };
      }),
    };
  });
}
