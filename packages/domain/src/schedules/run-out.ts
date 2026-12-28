import type { Schedule } from './schedule';

/** How long before the last date of a schedule its household is told (ADR-0042 §3). */
const notice = { weeks: 4 };

/**
 * The last date of a schedule that is about to run out of them, or has, given `today` in the
 * household's time zone: from four weeks before it (ADR-0042 §3). Undefined while it has dates for
 * longer, and for a schedule with a rule, which never runs out.
 */
export function runsOutAfter(
  { rules, extraDates, exceptionDates }: Schedule,
  today: Temporal.PlainDate,
): Temporal.PlainDate | undefined {
  if (rules.length > 0) return undefined;
  const inOrder = extraDates.toSorted((a, b) => Temporal.PlainDate.compare(a, b));
  // One that leaves out all of its dates runs out after them all the same.
  const last =
    inOrder.findLast((date) => !exceptionDates.some((left) => left.equals(date))) ?? inOrder.at(-1);
  if (!last || Temporal.PlainDate.compare(today, last.subtract(notice)) < 0) return undefined;
  return last;
}
