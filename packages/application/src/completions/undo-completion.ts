import {
  activityLog,
  announceChange,
  completions,
  inHousehold,
  occurrences,
  plans,
} from '@householdr/db';
import { can } from '@householdr/domain';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { HouseholdContext } from '../households/context';
import { backInPlans } from '../plans/back-in-plans';
import { planNextTime } from '../plans/next-time';
import { planningOf } from '../plans/planning';
import { replanOneOff } from '../tasks/place-one-off';
import { readOneOff } from '../tasks/stored-one-off';
import { creditedMembers, inPlanWeek, thisPlanWeek } from './completion-week';

/** What undoing sends (CODE-12): the completion, as the member saw it. */
const undoInput = v.object({ completion: v.pipe(v.string(), v.uuid()) });

type UndoCompletionResult =
  | { ok: true }
  /** Not a completion's id. */
  | { ok: false; error: 'invalid' }
  /** No such completion: undone already, or never made. */
  | { ok: false; error: 'not-found' }
  /** Only whoever logged it, a member it credits, or a head undoes it (ADR-0006 §4). */
  | { ok: false; error: 'not-allowed' }
  /** Its plan week is over: a correction is a head's ledger entry then (ADR-0006 §4). */
  | { ok: false; error: 'week-over' };

/**
 * Undoes a completion within its plan week (ADR-0006 §4, clarification): by whoever logged it, a
 * member it credits, or a head. Its occurrence is open again, and nobody is credited for it.
 * Undoing a completion that credits others is written to the activity log, once per member it
 * credited besides whoever undoes it (ADR-0018 §5). For a task counted from when it was last done,
 * the next one it brought gives way to it (ADR-0004 §8, clarification). One done ahead enters a plan
 * of its week that was made without it, and extra work is gone (ADR-0002 §4, clarification). With
 * `onlyOwn`, for someone's own tools, only one the actor did alone and logged themselves (ADR-0025
 * §1).
 */
export async function undoCompletion(
  context: HouseholdContext,
  input: unknown,
  { onlyOwn = false }: { onlyOwn?: boolean } = {},
): Promise<UndoCompletionResult> {
  const parsed = v.safeParse(undoInput, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const actor = context.member;
  const { householdId } = context;
  return inHousehold(context.db, householdId, async (tx): Promise<UndoCompletionResult> => {
    // As settling locks it, so that a week never settles with what is being undone.
    const planning = await planningOf(tx, { lock: true });
    const [found] = await tx
      .select({ occurrenceId: completions.occurrenceId })
      .from(completions)
      .where(eq(completions.id, parsed.output.completion));
    if (!found) return { ok: false, error: 'not-found' };
    // The occurrence first, as completing locks it, so an undo and a tap wait for each other.
    const [occurrence] = await tx
      .select({
        taskId: occurrences.taskId,
        date: occurrences.date,
        windowEnd: occurrences.windowEnd,
      })
      .from(occurrences)
      .where(eq(occurrences.id, found.occurrenceId))
      .for('update');
    const [completion] = await tx
      .select({
        loggedBy: completions.loggedBy,
        at: completions.at,
        weekStart: plans.weekStart,
        weekEnd: plans.weekEnd,
      })
      .from(completions)
      .innerJoin(plans, eq(plans.id, completions.planId))
      .where(eq(completions.id, parsed.output.completion));
    if (!completion || !occurrence) return { ok: false, error: 'not-found' };
    const credited = (await creditedMembers(tx, parsed.output.completion)).map((m) => m.id);
    const { loggedBy } = completion;
    const may = (inWeek: boolean) =>
      can(actor, { action: 'completion.undo', loggedBy, credited, inPlanWeek: inWeek });
    const alone = loggedBy === actor.id && credited.every((id) => id === actor.id);
    if (!may(true) || (onlyOwn && !alone)) return { ok: false, error: 'not-allowed' };
    const now = context.clock.now();
    const { today } = await thisPlanWeek(tx, now);
    if (!may(inPlanWeek(completion, today))) return { ok: false, error: 'week-over' };

    await tx.delete(completions).where(eq(completions.id, parsed.output.completion));
    // Extra work was never there to do, so nothing of it is left open.
    const extra = occurrence.date === null;
    const its = eq(occurrences.id, found.occurrenceId);
    if (extra) await tx.delete(occurrences).where(its);
    else await tx.update(occurrences).set({ status: 'open' }).where(its);
    const others = credited.filter((member) => member !== actor.id);
    if (others.length > 0) {
      const at = new Date(now.epochMilliseconds);
      await tx.insert(activityLog).values(
        others.map((subjectId) => ({
          householdId,
          at,
          actorId: actor.id,
          action: 'completion.undone' as const,
          subjectId,
        })),
      );
    }
    await announceChange(tx, 'completion', actor.id);
    if (extra) return { ok: true };
    await planNextTime(
      tx,
      { householdId, planning, now, actor: actor.id },
      occurrence.taskId,
      found.occurrenceId,
    );
    await backInPlans(
      tx,
      { householdId, planning, now, actor: actor.id },
      found.occurrenceId,
      completion.at,
    );
    // A one-off goes where its date and deadline are now, also in a plan made while it was done
    // (ADR-0006 §3, clarification).
    const oneOff = await readOneOff(tx, occurrence.taskId);
    if (oneOff && !oneOff.done) {
      await replanOneOff(tx, { householdId, planning, now, actor: actor.id }, oneOff.oneOff);
    }
    return { ok: true };
  });
}
