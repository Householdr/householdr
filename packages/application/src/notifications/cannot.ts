import { unavailabilities, type Transaction } from '@householdr/db';
import { and, eq, gt, lte } from 'drizzle-orm';

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/** Whether member `memberId` can't at `now` ("I can't today", ADR-0005 §3). */
export async function cannot(tx: Transaction, memberId: string, now: Temporal.Instant) {
  const rows = await tx
    .select({ id: unavailabilities.id })
    .from(unavailabilities)
    .where(
      and(
        eq(unavailabilities.memberId, memberId),
        lte(unavailabilities.startsAt, asDate(now)),
        gt(unavailabilities.endsAt, asDate(now)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
