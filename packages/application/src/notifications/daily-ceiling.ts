import { accounts, notifications, sentPushes, type Transaction } from '@householdr/db';
import { underCeiling } from '@householdr/domain';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';

/** The two ways a notification counts toward its account's daily ceiling (ADR-0014 §4–§5). */
type Counted = 'push' | 'email';

/** Which column says that the notification has its place in the ceiling, by how it goes. */
const columns = { push: 'pushCounted', email: 'emailCounted' } as const;

/** A notification about to go out, and how it counts already. */
interface Going {
  id: string;
  account: string;
  timeZone: string;
  pushCounted: boolean;
  emailCounted: boolean;
}

/**
 * A place in the ceiling as its sender holds it, to give it back: its id, or null if the
 * notification had one already. The notification itself keeps only that it counts, never which
 * place or when, since when an account was sent to is kept apart from what, for two days
 * (ADR-0012 §2, clarifications).
 */
export interface Place {
  id: string | null;
}

/**
 * Takes a place in the account's daily ceiling for a notification about to be pushed, or e-mailed
 * the same day, at `now`; null if none is left (ADR-0014 §4–§5, clarifications). It is taken
 * before sending, under a lock on the account, so two notifications decided at the same moment
 * never both take the last one. A notification has one place, which its push and its e-mail share.
 * Its caller has the notification locked, and commits before it sends. For a push that isn't a
 * reminder's, `reminders` says when the reminders still to be pushed go, which it leaves room for
 * (§4, clarification). A same-day e-mail leaves none (§5, clarification).
 */
export async function takePlace(
  tx: Transaction,
  as: Counted,
  { id, account, timeZone, pushCounted, emailCounted }: Going,
  now: Temporal.Instant,
  reminders: readonly Temporal.Instant[] = [],
): Promise<Place | null> {
  let place: Place = { id: null };
  if (!pushCounted && !emailCounted) {
    const taken = await newPlace(tx, { account, timeZone }, now, reminders);
    if (taken === null) return null;
    place = { id: taken };
  }
  await tx
    .update(notifications)
    .set({ [columns[as]]: true })
    .where(eq(notifications.id, id));
  return place;
}

/**
 * The id of a new place in the account's daily ceiling, taken at `now` under a lock on the account;
 * null if none is left, once `reminders` have room. The day is read in `timeZone`.
 */
export async function newPlace(
  tx: Transaction,
  { account, timeZone }: { account: string; timeZone: string },
  now: Temporal.Instant,
  reminders: readonly Temporal.Instant[],
): Promise<string | null> {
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
  if (!underCeiling(times, now, timeZone, reminders)) return null;
  const [taken] = await tx
    .insert(sentPushes)
    .values({ accountId: account, sentAt: new Date(now.epochMilliseconds) })
    .returning({ id: sentPushes.id });
  if (!taken) throw new Error('A place in the ceiling was not kept.');
  return taken.id;
}

/**
 * Gives back the place of a notification whose push or same-day e-mail didn't go out, since only
 * what was sent counts (ADR-0014 §4, clarification), unless it went out the other way or is about
 * to: they share it. A later try takes a place again, on the day it goes.
 */
export async function giveBackPlace(
  tx: Transaction,
  as: Counted,
  { id, account, place }: { id: string; account: string; place: Place },
) {
  const [row] = await tx
    .select({ pushCounted: notifications.pushCounted, emailCounted: notifications.emailCounted })
    .from(notifications)
    .where(eq(notifications.id, id))
    .for('update');
  if (!row) {
    // It went meanwhile, such as with its draft: only its sender still knows its place.
    if (place.id !== null) await tx.delete(sentPushes).where(eq(sentPushes.id, place.id));
    return;
  }
  if (!row[columns[as]]) return;
  await tx
    .update(notifications)
    .set({ [columns[as]]: false })
    .where(eq(notifications.id, id));
  if (row[columns[as === 'push' ? 'email' : 'push']]) return;
  // Without its id, both ways were being sent at once and neither went: the account's last place
  // is as old as theirs, give or take that sending.
  const one =
    place.id === null
      ? tx
          .select({ id: sentPushes.id })
          .from(sentPushes)
          .where(eq(sentPushes.accountId, account))
          .orderBy(desc(sentPushes.sentAt))
          .limit(1)
      : [place.id];
  await tx.delete(sentPushes).where(inArray(sentPushes.id, one));
}
