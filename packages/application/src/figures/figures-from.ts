import { households, type Transaction } from '@householdr/db';

/** The first day of the calendar month after `now`, in UTC, as the figures' months are. */
export const nextMonth = (now: Temporal.Instant) =>
  now.toZonedDateTimeISO('UTC').toPlainDate().with({ day: 1 }).add({ months: 1 });

/**
 * Has the household of `tx` count in the operator's figures from the next full month only: as it is
 * switched on again, or as someone in it is no longer a child, or their record isn't a child's any
 * more, which the app keeps no date of
 * (ADR-0052 §3, §5).
 */
export async function countFromNextMonth(tx: Transaction, now: Temporal.Instant) {
  await tx.update(households).set({ figuresFrom: nextMonth(now).toString() });
}
