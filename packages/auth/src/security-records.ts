import type { Clock } from '@householdr/application';
import { securityRecords, type Database, type Transaction } from '@householdr/db';
import { lte } from 'drizzle-orm';
import { deviceOf, type DeviceNames } from './device';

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
    occurredAt: asDate(clock.now()),
    ipAddress: client.address,
    ...deviceOf(client.userAgent),
  });
}

/**
 * Records that the holder of the account approved signing `device` in to it from another device, at
 * `address`, or that `guardian` did for a managed account, from where isn't needed (ADR-0010 §4,
 * ADR-0012 §2).
 */
export async function recordDeviceApproval(
  { db, clock }: { db: Transaction; clock: Clock },
  accountId: string,
  address: string,
  device: DeviceNames,
  guardian: string | null,
) {
  await db.insert(securityRecords).values({
    kind: 'device-approval',
    accountId,
    approvedBy: guardian,
    occurredAt: asDate(clock.now()),
    ipAddress: guardian ? null : address,
    browser: device.browser,
    system: device.system,
  });
}

/** Deletes the security records whose 90 days are over (ADR-0012 §5). Runs twice harmlessly. */
export async function deleteExpiredSecurityRecords({ db, clock }: { db: Database; clock: Clock }) {
  await db
    .delete(securityRecords)
    .where(lte(securityRecords.occurredAt, asDate(clock.now().subtract(kept))));
}
