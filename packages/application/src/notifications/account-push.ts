import {
  accountGuardians,
  accountHouseholds,
  accountPushes,
  accounts,
  accountSuspended,
  households,
  inHousehold,
  queueJob,
  sentPushes,
  takeOvers,
  type AccountPushKind,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { isTooLate, pushTime } from '@householdr/domain';
import { and, eq, inArray, isNotNull, isNull, lt, lte } from 'drizzle-orm';
import type { PushOutcome, PushTarget } from '../ports';
import { newPlace } from './daily-ceiling';
import { savedOf } from './preferences';
import type { PushDeliveryContext } from './push-context';
import { forgetGone, retryAfter } from './push-delivery';
import { remindersToPush } from './reminders';
import { workingPush } from './working-push';

// The pushes of account messages, which come from no household: to a child's guardians, besides
// their e-mail, whatever they chose (ADR-0014 §2, clarification), and to a child who takes their
// account over (ADR-0043 §4).

const asDate = (instant: Temporal.Instant) => new Date(instant.epochMilliseconds);

/**
 * Queues a job for each account message whose push is due, while push is offered and switched on
 * (ADR-0014 §7, ADR-0015 §4). Each is keyed by its row, so a tick that runs twice queues it once
 * (CODE-19).
 */
export async function queueDueAccountPushes(context: PushDeliveryContext & { queue: JobQueue }) {
  if (!context.pushOffered || !context.flags.isOn('push-notifications')) return;
  const now = asDate(context.clock.now());
  await context.db.transaction(async (tx) => {
    const due = await tx
      .select({ id: accountPushes.id })
      .from(accountPushes)
      .where(and(isNotNull(accountPushes.pushAfter), lte(accountPushes.pushAfter, now)));
    for (const { id } of due) await queueJob(context.queue, tx, 'account-push', { id });
  });
}

/** The push of an account message to send now, for the worker to write. */
export interface PreparedAccountPush {
  kind: AccountPushKind;
  /** When it was written, with the change that caused it. */
  at: Temporal.Instant;
  account: string;
  /** The account's culture, such as `nl-BE`, to write it in (ADR-0014 §6). */
  culture: string;
  /** Its place in the account's daily ceiling (ADR-0014 §4). */
  place: string;
  targets: PushTarget[];
}

/**
 * Decides the push of account message `id`, now that it is due, and returns it to send, or null
 * (ADR-0014 §2, §4, §7, clarifications). It keeps to what holds for every push: none while push isn't
 * offered or is switched off, to a suspended account, without a device that has it on, a day after
 * it was written, once it no longer holds, or over the daily ceiling, with room left for the day's reminders. The e-mail
 * says it all the same. One in quiet hours waits until they end. As it comes from no household, they
 * and the ceiling's day are read in the time zone of one the guardian is in, or in UTC.
 */
export async function prepareAccountPush(
  context: PushDeliveryContext,
  { id }: { id: string },
): Promise<PreparedAccountPush | null> {
  const { db } = context;
  const now = context.clock.now();
  const [waiting] = await db
    .select({ account: accountPushes.accountId })
    .from(accountPushes)
    .where(eq(accountPushes.id, id));
  if (!waiting) return null;
  const { account } = waiting;
  const timeZone = await timeZoneOf(db, account);
  const reminders = await remindersToPush(context, account, now);
  return db.transaction(async (tx) => {
    // The account first, as whatever deletes it does, and its rows with it.
    const [to] = await tx
      .select({ culture: accounts.culture, suspended: accountSuspended(accounts.id) })
      .from(accounts)
      .where(eq(accounts.id, account))
      .for('no key update');
    const [row] = await tx
      .select({ kind: accountPushes.kind, at: accountPushes.at })
      .from(accountPushes)
      .where(and(eq(accountPushes.id, id), lte(accountPushes.pushAfter, asDate(now))))
      .for('update');
    if (!to || !row) return null;
    const targets = await workingPush(tx, account, now);
    const at = Temporal.Instant.fromEpochMilliseconds(row.at.getTime());
    const offered = context.pushOffered && context.flags.isOn('push-notifications');
    const still = await stillTrue(tx, account, row);
    if (!still || !offered || to.suspended || targets.length === 0 || isTooLate(at, now)) {
      await tx.delete(accountPushes).where(eq(accountPushes.id, id));
      return null;
    }
    const { quietHours } = await savedOf(tx, account);
    const until = pushTime(now, quietHours, timeZone);
    if (Temporal.Instant.compare(until, now) > 0) {
      await tx
        .update(accountPushes)
        .set({ pushAfter: asDate(until) })
        .where(eq(accountPushes.id, id));
      return null;
    }
    const place = await newPlace(tx, { account, timeZone }, now, reminders);
    if (place === null) {
      await tx.delete(accountPushes).where(eq(accountPushes.id, id));
      return null;
    }
    // Taken off first, so a job that runs again never sends it twice (ADR-0014 §7).
    await tx.update(accountPushes).set({ pushAfter: null }).where(eq(accountPushes.id, id));
    return { kind: row.kind, at, account, culture: to.culture, place, targets };
  });
}

/** How far the taking over is that such a message is about, by the moment it is written at. */
const saidOf = (kind: AccountPushKind, at: Date) => {
  switch (kind) {
    case 'take-over-started':
    case 'child-takes-over':
      return and(eq(takeOvers.startedAt, at), isNull(takeOvers.reportedAt));
    case 'take-over-checking':
    case 'child-take-over-checking':
      return and(eq(takeOvers.toldAt, at), isNull(takeOvers.approvedAt));
    case 'take-over-goes-ahead':
    case 'child-take-over-goes-ahead':
      return eq(takeOvers.approvedAt, at);
    default:
      return null;
  }
};

/**
 * Whether what a message to `account` says still holds: that a child takes their account over, or that
 * it is being checked or goes ahead after that, until it goes on or ends, or the guardian it is to no
 * longer guards the child (ADR-0043 §3, §4). A message to a guardian doesn't say which child, so its
 * moment tells.
 */
async function stillTrue(
  tx: Transaction,
  account: string,
  { kind, at }: { kind: AccountPushKind; at: Date },
): Promise<boolean> {
  const said = saidOf(kind, at);
  if (said === null) return true;
  const theirs = tx
    .select({ id: accountGuardians.childId })
    .from(accountGuardians)
    .where(eq(accountGuardians.guardianId, account));
  const child = kind.startsWith('child-')
    ? inArray(takeOvers.accountId, theirs)
    : eq(takeOvers.accountId, account);
  return (await tx.$count(takeOvers, and(child, said))) > 0;
}

/** The time zone of a household of the account, the same one each time, or UTC if it is in none. */
async function timeZoneOf(db: Database, account: string): Promise<string> {
  const [household] = (await accountHouseholds(db, account)).toSorted();
  if (household === undefined) return 'UTC';
  const [row] = await inHousehold(db, household, (tx) =>
    tx.select({ timeZone: households.timeZone }).from(households),
  );
  return row?.timeZone ?? 'UTC';
}

/**
 * Records what came of an account message's push (ADR-0014 §4, §7, clarifications): once a device
 * took it, or none can any more, its row goes. If one may take it later, it is due again in 5
 * minutes. If none took it, its place in the daily ceiling is given back.
 */
export async function accountPushSent(
  context: PushDeliveryContext,
  sent: {
    id: string;
    account: string;
    place: string;
    outcomes: { endpoint: string; outcome: PushOutcome }[];
  },
) {
  const { db } = context;
  await forgetGone(db, sent.account, sent.outcomes);
  const some = (outcome: PushOutcome) => sent.outcomes.some((one) => one.outcome === outcome);
  await db.transaction(async (tx) => {
    if (!some('sent')) await tx.delete(sentPushes).where(eq(sentPushes.id, sent.place));
    if (!some('sent') && some('failed')) {
      await tx
        .update(accountPushes)
        .set({ pushAfter: asDate(context.clock.now().add(retryAfter)) })
        .where(eq(accountPushes.id, sent.id));
    } else await tx.delete(accountPushes).where(eq(accountPushes.id, sent.id));
  });
}

/**
 * Deletes the account messages' pushes written a day ago, which are too late to send (ADR-0014 §4,
 * ADR-0012 §5, clarifications). Runs twice harmlessly.
 */
export async function deleteOldAccountPushes(context: Pick<PushDeliveryContext, 'db' | 'clock'>) {
  const before = asDate(context.clock.now().subtract({ hours: 24 }));
  await context.db.delete(accountPushes).where(lt(accountPushes.at, before));
}
