import { pushSubscriptions, sessions, type Transaction } from '@householdr/db';
import { isKnownPushService } from '@householdr/domain';
import { and, eq, gt } from 'drizzle-orm';
import type { PushTarget } from '../ports';

/**
 * Where the account's pushes go at `now` (ADR-0014 §5, §7, clarification): the devices still signed
 * in, on a push service still known (ADR-0017 §6). None means the account has no working push.
 */
export async function workingPush(
  tx: Transaction,
  account: string,
  now: Temporal.Instant,
): Promise<PushTarget[]> {
  const targets = await tx
    .select({
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
    })
    .from(pushSubscriptions)
    .innerJoin(sessions, eq(sessions.id, pushSubscriptions.sessionId))
    .where(
      and(
        eq(pushSubscriptions.accountId, account),
        gt(sessions.expiresAt, new Date(now.epochMilliseconds)),
      ),
    );
  return targets.filter((target) => isKnownPushService(target.endpoint));
}
