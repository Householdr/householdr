import { accounts, notifications, sentPushes, type Transaction } from '@householdr/db';
import { underCeiling } from '@householdr/domain';
import { and, eq, gte, inArray } from 'drizzle-orm';

/** The two ways a notification counts toward its account's daily ceiling (ADR-0014 §4–§5). */
type Counted = 'push' | 'email';

/** Which column holds when the notification took its place in the ceiling, by how it goes. */
const columns = { push: 'pushCountedAt', email: 'emailCountedAt' } as const;

/** A notification about to go out, with the places it has already. */
interface Going {
  id: string;
  account: string;
  timeZone: string;
  pushCountedAt: Date | null;
  emailCountedAt: Date | null;
}

/**
 * Takes a place in the account's daily ceiling for a notification about to be pushed, or e-mailed
 * the same day, at `now`; false if none is left (ADR-0014 §4–§5, clarifications). It is taken
 * before sending, under a lock on the account, so two notifications decided at the same moment
 * never both take the last one. A notification has one place, which its push and its e-mail share.
 * Its caller has the notification locked, and commits before it sends.
 */
export async function takePlace(
  tx: Transaction,
  as: Counted,
  going: Going,
  now: Temporal.Instant,
): Promise<boolean> {
  const { id, account, timeZone } = going;
  let place = going.pushCountedAt ?? going.emailCountedAt;
  if (place === null) {
    await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, account))
      .for('no key update');
    const since = new Date(now.subtract({ hours: 25 }).epochMilliseconds);
    const sent = await tx
      .select({ at: sentPushes.sentAt })
      .from(sentPushes)
      .where(and(eq(sentPushes.accountId, account), gte(sentPushes.sentAt, since)));
    // One taken while this waited for the lock may be later than `now`, and counts all the same.
    const times = sent.map(({ at }) =>
      Temporal.Instant.fromEpochMilliseconds(Math.min(at.getTime(), now.epochMilliseconds)),
    );
    if (!underCeiling(times, now, timeZone)) return false;
    place = new Date(now.epochMilliseconds);
    await tx.insert(sentPushes).values({ accountId: account, sentAt: place });
  }
  await tx
    .update(notifications)
    .set({ [columns[as]]: place })
    .where(eq(notifications.id, id));
  return true;
}

/**
 * Gives back the place of a notification whose push or same-day e-mail didn't go out, since only
 * what was sent counts (ADR-0014 §4, clarification), unless it went out the other way or is about
 * to: they share it. A later try takes a place again, on the day it goes.
 */
export async function giveBackPlace(
  tx: Transaction,
  as: Counted,
  { id, account }: { id: string; account: string },
) {
  const [row] = await tx
    .select({
      pushCountedAt: notifications.pushCountedAt,
      emailCountedAt: notifications.emailCountedAt,
    })
    .from(notifications)
    .where(eq(notifications.id, id))
    .for('update');
  const place = row?.[columns[as]];
  if (!place) return;
  await tx
    .update(notifications)
    .set({ [columns[as]]: null })
    .where(eq(notifications.id, id));
  if (row[columns[as === 'push' ? 'email' : 'push']] !== null) return;
  // Places taken at the same moment are alike: any one of them goes.
  const one = tx
    .select({ id: sentPushes.id })
    .from(sentPushes)
    .where(and(eq(sentPushes.accountId, account), eq(sentPushes.sentAt, place)))
    .limit(1);
  await tx.delete(sentPushes).where(inArray(sentPushes.id, one));
}
