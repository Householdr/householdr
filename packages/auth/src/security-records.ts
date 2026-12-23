import type { Clock } from '@householdr/application';
import { securityRecords, type Database, type Transaction } from '@householdr/db';
import { lte } from 'drizzle-orm';
import { deviceOf } from './device';

/** How long a security record is kept (ADR-0012 §5), in whole days of 24 hours. */
const kept = Temporal.Duration.from({ hours: 90 * 24 });

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Records that the account signed in from `client` (ADR-0012 §2): when, from which IP address and
 * with which browser and system, by name. Confirming that it is still the same person signs nobody
 * in anew, so it isn't recorded.
 */
export async function recordSignIn(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  accountId: string,
  client: { address: string; userAgent: string | null },
) {
  await db.insert(securityRecords).values({
    accountId,
    signedInAt: asDate(clock.now()),
    ipAddress: client.address,
    ...deviceOf(client.userAgent),
  });
}

/** Deletes the security records whose 90 days are over (ADR-0012 §5). Runs twice harmlessly. */
export async function deleteExpiredSecurityRecords({ db, clock }: { db: Database; clock: Clock }) {
  await db
    .delete(securityRecords)
    .where(lte(securityRecords.signedInAt, asDate(clock.now().subtract(kept))));
}
