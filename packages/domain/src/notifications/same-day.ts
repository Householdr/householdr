import { householdDate } from '../households/date';
import { isAway, type AwayPeriod } from '../schedules/since-last-done';
import type { QuietHours } from './preferences';
import type { NotificationKind } from './recipients';
import { reminderTime } from './timing';

/** A task a notification is about, with when it can be done. */
export interface NotifiedTask {
  /** When it can no longer be done in its plan. */
  closes: Temporal.Instant;
  /**
   * For a task at set times, its window (ADR-0004 §4); none for one carried over from an earlier
   * week, which can be done any time in its new one (ADR-0002 §2, clarification).
   */
  setTimes: { start: Temporal.Instant; end: Temporal.Instant } | null;
}

/** The next morning e-mail a notification would wait for, and what its times are read in. */
export interface UntilMorning {
  now: Temporal.Instant;
  /** When that e-mail comes, as `emailTime` gives it. */
  morning: Temporal.Instant;
  quiet: QuietHours;
  timeZone: string;
  /** The household's periods away, when no reminder comes (ADR-0005 §5). */
  away: readonly AwayPeriod[];
}

/**
 * The kinds of notification that may need the same day (ADR-0014 §5, clarification): a swap
 * proposed, which may need an answer, and those of a plan change that may give a fixed task.
 */
const kinds: ReadonlySet<NotificationKind> = new Set([
  'swap.proposed',
  'plan.published',
  'plan.changed',
  'swap.accepted',
]);

/** Whether a notification of `kind` may need the same day, by the tasks it is about. */
export const mayNeedSameDay = (kind: NotificationKind) => kinds.has(kind);

/**
 * The tasks of `tasks` for which a notification of `kind` needs the same day, so it can't wait for
 * the next morning e-mail (ADR-0014 §5, clarification); with none, it waits. For a swap proposed,
 * those in it that close by the time that e-mail would come, as its answer would be too late. For a
 * plan change, of which `tasks` are those it gives the member: those at set times whose first
 * reminder is due before that e-mail, while they can still be done, unless the household is away
 * when that reminder would come, which is now if it was due already.
 */
export function sameDayTasks<Task extends NotifiedTask>(
  kind: NotificationKind,
  tasks: readonly Task[],
  { now, morning, quiet, timeZone, away }: UntilMorning,
): Task[] {
  if (!mayNeedSameDay(kind)) return [];
  const isOpen = (end: Temporal.Instant) => Temporal.Instant.compare(end, now) > 0;
  if (kind === 'swap.proposed') {
    return tasks.filter(
      ({ closes }) => isOpen(closes) && Temporal.Instant.compare(closes, morning) <= 0,
    );
  }
  return tasks.filter(({ setTimes }) => {
    if (setTimes === null || !isOpen(setTimes.end)) return false;
    const due = reminderTime(setTimes.start, quiet, timeZone);
    if (Temporal.Instant.compare(due, morning) >= 0) return false;
    const comes = Temporal.Instant.compare(due, now) < 0 ? now : due;
    return !isAway(householdDate(comes, timeZone), away);
  });
}
