import { didIt, type OwnTasksContext } from '../plans/own-tasks';
import { ownWeeks } from '../plans/own-weeks';
import { completeOccurrence } from './complete-occurrence';
import { undoCompletion } from './undo-completion';

/** Whose access key asks, and what it may do (ADR-0025 §2). */
interface Holder {
  accountId: string;
  mayMark: boolean;
}

/** Why someone's tool can't mark a task done, or undo it. */
type MarkFailure =
  /** The key only reads. */
  | { ok: false; error: 'read-only' }
  /** No such task among their own, or not any more: someone else did it, or it closed. */
  | { ok: false; error: 'not-found' };

type MarkResult =
  | { ok: true }
  | MarkFailure
  /** It is in next week's plan only, which hasn't begun. */
  | { ok: false; error: 'not-this-week' };

type UnmarkResult =
  | { ok: true }
  | MarkFailure
  /** Someone else logged it, or did it with them, so it is undone in the app (ADR-0025 §1). */
  | { ok: false; error: 'not-alone' }
  /** Its plan week is over (ADR-0006 §4). */
  | { ok: false; error: 'week-over' };

/** One of the holder's own tasks, by its id, with the household it is in. */
async function ownTask(context: OwnTasksContext, { accountId }: Holder, id: string) {
  for (const { householdId, member, weeks } of await ownWeeks(context, accountId)) {
    const task = weeks.flatMap(({ own }) => own).find((one) => one.id === id);
    if (task) return { task, member, household: { ...context, householdId, member } };
  }
  return undefined;
}

/**
 * Marks one of the holder's own tasks done, by them, as their tap in the app does (ADR-0025 §1).
 * One they did already stays as it is.
 */
export async function markOwnTask(
  context: OwnTasksContext,
  holder: Holder,
  id: string,
): Promise<MarkResult> {
  if (!holder.mayMark) return { ok: false, error: 'read-only' };
  const found = await ownTask(context, holder, id);
  if (!found) return { ok: false, error: 'not-found' };
  const { task, member, household } = found;
  if (didIt(task, member.id)) return { ok: true };
  const input = { occurrence: task.occurrence };
  const result = await completeOccurrence(household, input, { onlyOwn: true });
  if (result.ok) return { ok: true };
  if (result.error === 'already-done' && result.doers.some((doer) => doer.id === member.id)) {
    return { ok: true };
  }
  return { ok: false, error: result.error === 'not-this-week' ? 'not-this-week' : 'not-found' };
}

/**
 * Undoes that the holder did one of their own tasks, if they alone did it and logged it themselves
 * (ADR-0025 §1). One that is open stays so.
 */
export async function unmarkOwnTask(
  context: OwnTasksContext,
  holder: Holder,
  id: string,
): Promise<UnmarkResult> {
  if (!holder.mayMark) return { ok: false, error: 'read-only' };
  const found = await ownTask(context, holder, id);
  if (!found) return { ok: false, error: 'not-found' };
  const { task, member, household } = found;
  if (task.status === 'open') return { ok: true };
  if (!task.completion || !didIt(task, member.id)) return { ok: false, error: 'not-found' };
  const input = { completion: task.completion.id };
  const result = await undoCompletion(household, input, { onlyOwn: true });
  // Undone meanwhile, such as in the app.
  if (result.ok || result.error === 'not-found') return { ok: true };
  return { ok: false, error: result.error === 'week-over' ? 'week-over' : 'not-alone' };
}
