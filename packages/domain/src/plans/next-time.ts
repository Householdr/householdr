import type { AwayPeriod } from '../schedules/since-last-done';
import type { PlanWeek } from '../schedules/week';
import { nextDate, type SinceLastDoneRecurrence } from './week-occurrences';

interface NextTimeInput {
  /** The task as it stands now that it was done, or that was taken back. */
  recurrence: SinceLastDoneRecurrence;
  away: readonly AwayPeriod[];
  /** Its open occurrences in the plans below. */
  open: readonly { id: string; date: Temporal.PlainDate }[];
  /** The plans of the weeks that aren't over, soonest first, each with the dates it holds. */
  plans: readonly { week: PlanWeek; holds: ReadonlySet<string> }[];
  /** The one of `open` whose completion was just taken back. */
  takenBack?: string;
}

export interface NextTime {
  /** The date of the task's next occurrence. */
  date: Temporal.PlainDate;
  /** The weeks whose plan it is still to enter. */
  enters: PlanWeek[];
  /** The open occurrences that aren't its next any more, which leave the plans they are in. */
  leaves: string[];
  /**
   * The open ones from before it was last done: this week's work, which no later plan holds and
   * which closes as missed once this week is over (ADR-0002 §2).
   */
  closes: string[];
}

/**
 * What the plans already made do once a "since last done" task is done, or that is taken back
 * (ADR-0004 §8, clarification). Its next occurrence is in the plan of the week it is due in and in
 * those after it, as it is when these are drafted: until it is done, it is carried over. The one
 * that was next until now gives way to it. An occurrence taken back is the next one itself, unless
 * the task was done again since, on its day or later: then the next stays as it is, and the one taken
 * back can be done until its week is over (ADR-0006 §2, clarification). Nor is it when the one the task
 * is due on now is open and comes before it, as after several are taken back: then that one is.
 */
export function nextTime({ recurrence, away, open, plans, takenBack }: NextTimeInput): NextTime {
  const { lastDone } = recurrence;
  // What was due by the last time it was done was that time's work, not the next.
  const isLater = ({ date }: { date: Temporal.PlainDate }) =>
    !lastDone || Temporal.PlainDate.compare(date, lastDone) > 0;
  const later = open.filter(isLater);
  const due = nextDate(recurrence, away);
  const back = later.find(({ id }) => id === takenBack)?.date;
  const isDueFirst =
    back !== undefined &&
    Temporal.PlainDate.compare(due, back) < 0 &&
    later.some((o) => o.date.equals(due));
  const date = isDueFirst ? due : (back ?? due);
  return {
    date,
    enters: plans
      .filter(
        ({ week, holds }) =>
          Temporal.PlainDate.compare(date, week.end) < 0 && !holds.has(date.toString()),
      )
      .map(({ week }) => week),
    leaves: later.filter((o) => !o.date.equals(date)).map(({ id }) => id),
    closes: open.filter((o) => !isLater(o)).map(({ id }) => id),
  };
}
