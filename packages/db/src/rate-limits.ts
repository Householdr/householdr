import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { rateLimits } from './auth-schema';
import type { Database, Transaction } from './connection';

/** One count an attempt goes under, and how long a number of failures makes the next one wait. */
export interface Limit {
  key: string;
  waitAfter: (failures: number) => Temporal.Duration;
}

/** A count, and its times. */
interface CountBefore {
  count: number;
  changedAt: Temporal.Instant;
  expiresAt: Temporal.Instant;
}

/** An attempt `countAttempt` counted, with what its counts were before, to take it back. */
export interface CountedAttempt {
  at: Temporal.Instant;
  before: ReadonlyMap<string, CountBefore>;
}

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);
const asInstant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());
const isAfter = (a: Temporal.Instant, b: Temporal.Instant) => Temporal.Instant.compare(a, b) > 0;

/**
 * The counts under `keys`, each locked until `tx` ends, with a forgotten one for a key never
 * counted. One statement adds and locks: a count deleted between two would be left unlocked, and
 * what came next uncounted. `keys` are sorted, so two transactions can't each hold a count the
 * other one waits for.
 */
function lockCounts(tx: Transaction, keys: readonly string[], now: Temporal.Instant) {
  const forgotten = { count: 0, changedAt: asDate(now), expiresAt: asDate(now) };
  return tx
    .insert(rateLimits)
    .values(keys.map((key) => ({ key, ...forgotten })))
    .onConflictDoUpdate({ target: rateLimits.key, set: { key: sql`excluded.key` } })
    .returning();
}

/**
 * Counts an attempt at `now` under every limit, as a failure until it turns out not to be one
 * (`withdrawAttempt`), unless a limit still makes it wait: then nothing is counted and the answer
 * is until when (ADR-0010 §2, clarification). Concurrent attempts queue on the counts' rows, so a
 * burst of them can't slip in before the first ones are counted. A count is forgotten
 * `forgetAfter` after it last went up.
 */
export async function countAttempt(
  db: Database,
  limits: readonly Limit[],
  now: Temporal.Instant,
  forgetAfter: Temporal.Duration,
): Promise<{ waitUntil: Temporal.Instant } | { counted: CountedAttempt }> {
  await deleteForgottenCounts(db, now);
  const keys = [...new Set(limits.map((limit) => limit.key))].sort();
  return db.transaction(async (tx) => {
    const rows = await lockCounts(tx, keys, now);
    const counts = new Map(
      rows
        .filter((row) => isAfter(asInstant(row.expiresAt), now))
        .map((row) => [
          row.key,
          {
            count: row.count,
            changedAt: asInstant(row.changedAt),
            expiresAt: asInstant(row.expiresAt),
          },
        ]),
    );
    let waitUntil: Temporal.Instant | undefined;
    for (const limit of limits) {
      const counted = counts.get(limit.key);
      if (!counted || counted.count === 0) continue;
      const wait = limit.waitAfter(counted.count);
      // No wait is due: one from the last attempt's time would wait if the clock went back since.
      if (wait.blank) continue;
      const until = counted.changedAt.add(wait);
      if (isAfter(until, now) && (!waitUntil || isAfter(until, waitUntil))) waitUntil = until;
    }
    if (waitUntil) return { waitUntil };
    const before = new Map<string, CountBefore>();
    for (const key of keys) {
      const counted = counts.get(key);
      before.set(key, counted ?? { count: 0, changedAt: now, expiresAt: now });
      const next = {
        count: (counted?.count ?? 0) + 1,
        changedAt: asDate(now),
        expiresAt: asDate(now.add(forgetAfter)),
      };
      await tx
        .insert(rateLimits)
        .values({ key, ...next })
        .onConflictDoUpdate({ target: rateLimits.key, set: next });
    }
    return { counted: { at: now, before } };
  });
}

/**
 * Takes back an attempt counted under `key` that wasn't a failure. Unless another attempt has
 * counted since, the count also gets back the times it had, so the next attempt waits only on the
 * failures and is forgotten when they would be.
 */
export async function withdrawAttempt(
  db: Database,
  attempt: CountedAttempt,
  key: string,
): Promise<void> {
  const before = attempt.before.get(key);
  if (!before) return;
  // One counted since at the same moment left the same time, but a higher count.
  const ours = sql`(${rateLimits.changedAt} = ${asDate(attempt.at)} and ${rateLimits.count} <= ${before.count + 1})`;
  await db
    .update(rateLimits)
    .set({
      count: sql`${rateLimits.count} - 1`,
      changedAt: sql`case when ${ours} then ${asDate(before.changedAt)} else ${rateLimits.changedAt} end`,
      expiresAt: sql`case when ${ours} then ${asDate(before.expiresAt)} else ${rateLimits.expiresAt} end`,
    })
    .where(and(eq(rateLimits.key, key), gt(rateLimits.count, 0)));
}

/** Forgets the count under `key` at once. */
export async function forgetCount(db: Database | Transaction, key: string): Promise<void> {
  await db.delete(rateLimits).where(eq(rateLimits.key, key));
}

/**
 * Deletes the counts forgotten by `now`, and returns how many (ADR-0012 §5, clarification). Counts
 * another attempt holds are left for the next time, so cleaning never waits on an attempt or
 * deadlocks with one.
 */
export async function deleteForgottenCounts(db: Database, now: Temporal.Instant): Promise<number> {
  const forgotten = db
    .select({ key: rateLimits.key })
    .from(rateLimits)
    .where(lte(rateLimits.expiresAt, asDate(now)))
    .for('update', { skipLocked: true });
  const { rowCount } = await db.delete(rateLimits).where(inArray(rateLimits.key, forgotten));
  return rowCount ?? 0;
}

/** At most `max` in every `window`, counted from the first. */
export interface Allowance {
  key: string;
  max: number;
  window: Temporal.Duration;
}

/**
 * Counts one more under every allowance at `now`, inside `tx`, unless one of them is used up:
 * then nothing is counted and the answer is false (ADR-0017 §5, clarification). A window starts
 * with its first count and is forgotten when it ends. Concurrent counts queue on the rows.
 */
export async function countAllowed(
  tx: Transaction,
  allowances: readonly Allowance[],
  now: Temporal.Instant,
): Promise<boolean> {
  const keys = [...new Set(allowances.map((allowance) => allowance.key))].sort();
  const rows = await lockCounts(tx, keys, now);
  const open = new Map(
    rows.filter((row) => isAfter(asInstant(row.expiresAt), now)).map((row) => [row.key, row]),
  );
  if (allowances.some((allowance) => (open.get(allowance.key)?.count ?? 0) >= allowance.max)) {
    return false;
  }
  for (const allowance of allowances) {
    const row = open.get(allowance.key);
    const next = {
      count: (row?.count ?? 0) + 1,
      changedAt: asDate(now),
      expiresAt: row?.expiresAt ?? asDate(now.add(allowance.window)),
    };
    await tx.update(rateLimits).set(next).where(eq(rateLimits.key, allowance.key));
  }
  return true;
}
