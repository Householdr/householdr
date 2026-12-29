import { assignments, swaps, type Transaction } from '@householdr/db';
import { and, eq, inArray, or } from 'drizzle-orm';

/**
 * Closes every swap that waits for an answer with one of `changed` in it, on either side, as those
 * assignments changed hands or became nobody's at `now` (ADR-0002 §5, clarification): it is void, as
 * one withdrawn, and nobody is told. Its caller holds the household's planning lock, as answering and
 * withdrawing do, so only the first of them counts (ADR-0019 §6).
 */
export async function closeOffersOf(
  tx: Transaction,
  now: Temporal.Instant,
  changed: readonly string[],
) {
  if (changed.length === 0) return;
  await tx
    .update(swaps)
    .set({ status: 'void', answeredAt: new Date(now.epochMilliseconds) })
    .where(
      and(
        eq(swaps.status, 'pending'),
        or(inArray(swaps.give, changed), inArray(swaps.take, changed)),
      ),
    );
}

/** Closes them for `occurrence`, which was done at `now`, in whichever plans it is. */
export async function closeOffersOfDone(
  tx: Transaction,
  now: Temporal.Instant,
  occurrence: string,
) {
  const rows = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(eq(assignments.occurrenceId, occurrence));
  await closeOffersOf(
    tx,
    now,
    rows.map(({ id }) => id),
  );
}
