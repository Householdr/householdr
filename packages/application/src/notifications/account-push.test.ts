import { createECDH, randomBytes } from 'node:crypto';
import {
  accountGuardians,
  accountPushes,
  accounts,
  members,
  notificationPreferences,
  pushSubscriptions,
  sentPushes,
  sessions,
  suspensions,
  takeOvers,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plannedHousehold } from '../plans/testing';
import { managedTestAccount, settableClock, settableFlags } from '../testing';
import {
  accountPushSent,
  deleteOldAccountPushes,
  prepareAccountPush,
  queueDueAccountPushes,
} from './account-push';

// The pushes of account messages, to a child's guardians (ADR-0014 §2, §4, §7, clarifications), on a
// real database (TEST-11). Invented endpoints and keys (TEST-8).

let db: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const keys = {
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
};
let next = 0;

/** A guardian in no household, who has push on for a phone unless told otherwise. */
const guardian = async ({ phone = true } = {}) => {
  const [account] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `guardian-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!account) throw new Error('No account');
  const endpoint = phone ? await phoneOf(account.id) : null;
  return { account: account.id, endpoint };
};

const phoneOf = async (accountId: string) => {
  const [session] = await db
    .insert(sessions)
    .values({ userId: accountId, token: `t-${String(++next)}`, expiresAt: new Date('2027-01-01') })
    .returning({ id: sessions.id });
  if (!session) throw new Error('No session');
  const endpoint = `https://fcm.googleapis.com/fcm/send/device-${String(++next)}`;
  await db
    .insert(pushSubscriptions)
    .values({ accountId, sessionId: session.id, endpoint, ...keys });
  return endpoint;
};

/** At `now`, a message to `account` written at `at`, or just then. */
const message = async (account: string, now: string, at = now) => {
  const [row] = await db
    .insert(accountPushes)
    .values({
      kind: 'child-removed',
      accountId: account,
      at: new Date(at),
      pushAfter: new Date(at),
    })
    .returning({ id: accountPushes.id });
  if (!row) throw new Error('No message');
  const clock = settableClock(Temporal.Instant.from(now));
  return { id: row.id, clock, context: { db, clock, flags: settableFlags(), pushOffered: true } };
};

/** When the message's push is due, null while it is being sent, or undefined once it is gone. */
const dueAt = async (id: string) => {
  const [row] = await db.select().from(accountPushes).where(eq(accountPushes.id, id));
  return row && (row.pushAfter?.toISOString() ?? null);
};
const placesOf = (account: string) => db.$count(sentPushes, eq(sentPushes.accountId, account));

/** 10:00 in UTC, and 22:00, in the quiet hours. */
const day = '2026-10-08T10:00:00Z';
const night = '2026-10-08T22:00:00Z';

describe('queueDueAccountPushes (ADR-0014 §7)', () => {
  const queued = async (id: string) => {
    const jobs = await queue.fetch<Jobs['account-push']>('account-push', { batchSize: 100 });
    return jobs.filter(({ data }) => data.id === id).map(({ data }) => data);
  };

  it('queues each that is due, once, by its row', async () => {
    const { id, context } = await message((await guardian()).account, day);
    await queueDueAccountPushes({ ...context, queue });
    await queueDueAccountPushes({ ...context, queue });
    expect(await queued(id)).toEqual([{ id }]);
  });

  it('queues none before it is due, nor while push is switched off or not offered', async () => {
    const { id, context } = await message((await guardian()).account, day);
    const early = settableClock(Temporal.Instant.from('2026-10-08T09:59:00Z'));
    await queueDueAccountPushes({ ...context, clock: early, queue });
    const flags = settableFlags({ 'push-notifications': false });
    await queueDueAccountPushes({ ...context, flags, queue });
    await queueDueAccountPushes({ ...context, pushOffered: false, queue });
    expect(await queued(id)).toEqual([]);
  });
});

describe('that a child takes their account over (ADR-0043 §4)', () => {
  /** A child who takes their account over since `day`, a guardian, and the push to each about it. */
  const taking = async () => {
    const { account } = await guardian();
    const child = await managedTestAccount(db, { guardians: [account] });
    await phoneOf(child);
    const email = `mia-${String(++next)}@example.org`;
    await db.insert(takeOvers).values({ accountId: child, email, startedAt: new Date(day) });
    const push = async (kind: 'take-over-started' | 'child-takes-over', to: string) => {
      const { id, context } = await message(to, day);
      await db.update(accountPushes).set({ kind }).where(eq(accountPushes.id, id));
      return { id, send: () => prepareAccountPush(context, { id }) };
    };
    const pushes = [
      await push('take-over-started', child),
      await push('child-takes-over', account),
    ] as const;
    return { account, child, pushes };
  };

  it('is pushed while they do', async () => {
    const { child, account, pushes } = await taking();
    expect(await pushes[0].send()).toMatchObject({ kind: 'take-over-started', account: child });
    expect(await pushes[1].send()).toMatchObject({ kind: 'child-takes-over', account });
  });

  it('isn’t pushed any more once that is over, also when they asked again', async () => {
    for (const again of [false, true]) {
      const { child, account, pushes } = await taking();
      const theirs = eq(takeOvers.accountId, child);
      if (again)
        await db
          .update(takeOvers)
          .set({ startedAt: new Date(night) })
          .where(theirs);
      else await db.delete(takeOvers).where(theirs);
      // Another child of the same guardian who does is no reason.
      const other = await managedTestAccount(db, { guardians: [account] });
      const email = `mia-${String(++next)}@example.org`;
      await db.insert(takeOvers).values({ accountId: other, email, startedAt: new Date(night) });
      for (const { id, send } of pushes) {
        expect(await send()).toBeNull();
        expect(await dueAt(id)).toBeUndefined();
      }
    }
  });

  it('is pushed as it is checked and then goes ahead, each only until the next (§3)', async () => {
    const { child, account } = await taking();
    const theirs = eq(takeOvers.accountId, child);
    const at = new Date(day);
    const waiting = async (what: 'started' | 'checking' | 'goes-ahead') => {
      const { id, context } = await message(account, day);
      const kind = what === 'started' ? 'child-takes-over' : (`child-take-over-${what}` as const);
      await db.update(accountPushes).set({ kind }).where(eq(accountPushes.id, id));
      return prepareAccountPush(context, { id });
    };
    await db.update(takeOvers).set({ reportedAt: at, toldAt: at }).where(theirs);
    expect(await waiting('started')).toBeNull();
    expect(await waiting('goes-ahead')).toBeNull();
    expect(await waiting('checking')).toMatchObject({ kind: 'child-take-over-checking' });
    await db.update(takeOvers).set({ approvedAt: at }).where(theirs);
    expect(await waiting('checking')).toBeNull();
    expect(await waiting('goes-ahead')).toMatchObject({ kind: 'child-take-over-goes-ahead' });
    await db.delete(takeOvers).where(theirs);
    expect(await waiting('goes-ahead')).toBeNull();
  });

  it('isn’t pushed to someone who no longer guards them', async () => {
    const { child, pushes } = await taking();
    await db.delete(accountGuardians).where(eq(accountGuardians.childId, child));
    expect(await pushes[1].send()).toBeNull();
    expect(await pushes[0].send()).not.toBeNull();
  });
});

describe('prepareAccountPush (ADR-0014 §2, §4, clarifications)', () => {
  it('gives the push to every device, whatever they chose, once', async () => {
    const { account, endpoint } = await guardian();
    const second = await phoneOf(account);
    const app = ['plan.published', 'reminders', 'plan.changed', 'swaps', 'plan.drafted', 'head'];
    await db.insert(notificationPreferences).values({
      accountId: account,
      channels: Object.fromEntries(app.map((category) => [category, 'app'])),
      ...{ quietStart: '21:30', quietEnd: '07:30', emailFallback: false, version: 1 },
    });
    const { id, context } = await message(account, day);
    const push = await prepareAccountPush(context, { id });
    expect(push).toMatchObject({ kind: 'child-removed', account });
    expect(push?.targets.map((target) => target.endpoint).sort()).toEqual(
      [endpoint, second].sort(),
    );
    expect(await dueAt(id)).toBeNull();
    expect(await prepareAccountPush(context, { id })).toBeNull();
    expect(await placesOf(account)).toBe(1);
  });

  it('waits until quiet hours end, in UTC for a guardian in no household', async () => {
    const { id, context, clock } = await message((await guardian()).account, night);
    expect(await prepareAccountPush(context, { id })).toBeNull();
    expect(await dueAt(id)).toBe('2026-10-09T07:30:00.000Z');
    clock.advance(Temporal.Duration.from({ hours: 9, minutes: 30 }));
    expect(await prepareAccountPush(context, { id })).not.toBeNull();
  });

  it('reads quiet hours in the time zone of the household they are in', async () => {
    const h = await plannedHousehold(db);
    const [robin] = await h.inIt((tx) =>
      tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.robin)),
    );
    if (!robin?.account) throw new Error('No account');
    await phoneOf(robin.account);
    // 05:40 in UTC is 07:40 in Brussels, after the quiet hours there.
    const morning = await message(robin.account, '2026-10-08T05:40:00Z');
    expect(await prepareAccountPush(morning.context, morning)).not.toBeNull();
    const evening = await message(robin.account, '2026-10-08T20:00:00Z');
    expect(await prepareAccountPush(evening.context, evening)).toBeNull();
    expect(await dueAt(evening.id)).toBe('2026-10-09T05:30:00.000Z');
  });

  it('drops one that can’t go: switched off, no device, suspended, or a day old', async () => {
    const { account } = await guardian();
    const off = await message(account, day);
    const flags = settableFlags({ 'push-notifications': false });
    expect(await prepareAccountPush({ ...off.context, flags }, off)).toBeNull();
    const none = await message(account, day);
    expect(await prepareAccountPush({ ...none.context, pushOffered: false }, none)).toBeNull();
    const old = await message(account, day, '2026-10-07T10:00:00Z');
    expect(await prepareAccountPush(old.context, old)).toBeNull();
    const without = await message((await guardian({ phone: false })).account, day);
    expect(await prepareAccountPush(without.context, without)).toBeNull();
    await db.insert(suspensions).values({
      ...{ accountId: account, reason: 'taken-over', caseNumber: '1', suspendedAt: new Date(day) },
    });
    const suspended = await message(account, day);
    expect(await prepareAccountPush(suspended.context, suspended)).toBeNull();
    for (const { id } of [off, none, old, without, suspended]) {
      expect(await dueAt(id)).toBeUndefined();
    }
    expect(await placesOf(account)).toBe(0);
  });

  it('counts toward the 5 of a day, and isn’t sent beyond them (§4)', async () => {
    const { account } = await guardian();
    for (let sent = 0; sent < 5; sent += 1) {
      const { id, context } = await message(account, day);
      expect(await prepareAccountPush(context, { id })).not.toBeNull();
    }
    const { id, context } = await message(account, day);
    expect(await prepareAccountPush(context, { id })).toBeNull();
    expect(await dueAt(id)).toBeUndefined();
    expect(await placesOf(account)).toBe(5);
  });
});

describe('accountPushSent (ADR-0014 §4, §7, clarifications)', () => {
  /** What is left once the device answers `outcome`. */
  const after = async (outcome: 'sent' | 'gone' | 'failed') => {
    const { account, endpoint } = await guardian();
    const { id, context } = await message(account, day);
    const push = await prepareAccountPush(context, { id });
    if (!push || endpoint === null) throw new Error('No push');
    await accountPushSent(context, { id, ...push, outcomes: [{ endpoint, outcome }] });
    return {
      due: await dueAt(id),
      places: await placesOf(account),
      devices: await db.$count(pushSubscriptions, eq(pushSubscriptions.accountId, account)),
    };
  };

  it('forgets one that was sent, and counts it', async () => {
    expect(await after('sent')).toEqual({ due: undefined, places: 1, devices: 1 });
  });

  it('tries one that failed again in 5 minutes, and gives its place back', async () => {
    expect(await after('failed')).toEqual({
      ...{ due: '2026-10-08T10:05:00.000Z', places: 0, devices: 1 },
    });
  });

  it('forgets one whose device is gone, with the device', async () => {
    expect(await after('gone')).toEqual({ due: undefined, places: 0, devices: 0 });
  });
});

it('deletes those written a day ago (ADR-0012 §5, clarification)', async () => {
  const { account } = await guardian();
  const old = await message(account, day, '2026-10-07T09:59:00Z');
  const kept = await message(account, day, '2026-10-07T10:01:00Z');
  await deleteOldAccountPushes(kept.context);
  expect(await dueAt(old.id)).toBeUndefined();
  expect(await dueAt(kept.id)).toBe('2026-10-07T10:01:00.000Z');
});
