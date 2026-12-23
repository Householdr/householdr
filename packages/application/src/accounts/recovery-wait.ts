import { accounts, members, type Database, type Transaction } from '@householdr/db';
import { eq } from 'drizzle-orm';
import type { Clock } from '../ports';

/** How long risky actions wait after a recovery with a code (ADR-0030 §2). */
export const recoveryWaitTime = Temporal.Duration.from({ hours: 7 * 24 });

/** The action waits, as someone got back into the account with a recovery code (ADR-0030 §2). */
export interface RecoveryWaits {
  ok: false;
  error: 'recovery-wait';
}

/** Who asks for what may wait. */
export interface MayWait {
  /**
   * Whether the operator does it, once certain who asks (ADR-0018 §2, clarification): nothing waits
   * then.
   */
  byOperator?: boolean;
}

/**
 * Until when the risky actions of the account wait, as someone got back into it with a recovery
 * code; null when they don't (ADR-0030 §2). This is the one place that says so: whatever waits asks
 * it. The wait starts as every session of the account ends, so one read by a session's request
 * holds for that request.
 */
export async function recoveryWait(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  accountId: string,
): Promise<Temporal.Instant | null> {
  const [account] = await db
    .select({ until: accounts.waitsUntil })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account?.until) return null;
  const until = Temporal.Instant.fromEpochMilliseconds(account.until.getTime());
  return Temporal.Instant.compare(until, clock.now()) > 0 ? until : null;
}

/** Whether the risky actions of member `memberId`'s own account wait, if it has one (ADR-0030 §2). */
export async function memberWaits(tx: Transaction, clock: Clock, memberId: string) {
  const [own] = await tx
    .select({ account: members.accountId })
    .from(members)
    .where(eq(members.id, memberId));
  if (!own?.account) return false;
  return (await recoveryWait({ db: tx, clock }, own.account)) !== null;
}
