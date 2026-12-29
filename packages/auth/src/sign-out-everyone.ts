import {
  accounts,
  accessKeys,
  calendarAddresses,
  deviceRequests,
  sessions,
  verifications,
  type Transaction,
} from '@householdr/db';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { SessionsContext } from './sessions';

/** What signing everyone out ends, or would. */
export interface EveryoneSignedOut {
  /** The sessions that could still be used. */
  sessions: number;
  /** The requests to sign in a new device that waited to be approved or collected. */
  deviceRequests: number;
  /** The addresses of people's own calendars that worked (ADR-0041 §2). */
  calendarAddresses: number;
  /** The keys people made for their own tools (ADR-0025 §2). */
  accessKeys: number;
}

/**
 * Signs every account out on every device, for the operator to respond to an incident (ADR-0017
 * §11): as `signOutOtherDevices` does for one account, but for all, with no session kept. What was
 * made in a session goes with it, such as its push subscriptions (ADR-0012 §2, clarification), and
 * nobody collects a session a device asked for before (ADR-0010 §4). Links to reset a password stop
 * too, as `suspendAccount` stops one account's; whoever needs one asks for a new one. Every account is
 * held, so a session or link just being made is ended too, or is made after this by signing in or
 * asking again. It changes nothing with `preview`, and says how many it would end.
 */
export async function signOutEveryone(
  { db, clock }: SessionsContext,
  { preview }: { preview: boolean },
): Promise<EveryoneSignedOut> {
  const now = new Date(clock.now().epochMilliseconds);
  const waiting = isNull(deviceRequests.usedAt);
  const count = async (tx: Transaction): Promise<EveryoneSignedOut> => ({
    sessions: await tx.$count(sessions, gt(sessions.expiresAt, now)),
    deviceRequests: await tx.$count(
      deviceRequests,
      and(waiting, gt(deviceRequests.expiresAt, now)),
    ),
    calendarAddresses: await tx.$count(calendarAddresses),
    accessKeys: await tx.$count(accessKeys),
  });
  return db.transaction(async (tx) => {
    if (preview) return count(tx);
    // As `holdAccount` holds one: first, as every change of an account does (`holds.ts`).
    await tx.execute(sql`lock table ${accounts} in exclusive mode`);
    const ended = await count(tx);
    await tx.delete(verifications).where(eq(verifications.purpose, 'password-reset'));
    await tx.delete(deviceRequests).where(waiting);
    await tx.delete(sessions);
    await tx.delete(calendarAddresses);
    await tx.delete(accessKeys);
    return ended;
  });
}
