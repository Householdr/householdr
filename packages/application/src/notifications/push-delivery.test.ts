import { createECDH, randomBytes } from 'node:crypto';
import {
  accounts,
  assignments,
  households,
  members,
  notificationPreferences,
  notifications,
  profileGuardians,
  pushSubscriptions,
  sentPushes,
  sessions,
  suspensions,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { testDatabase, startTestQueue } from '@householdr/db/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { makeGrownAdultsIn } from '../households/coming-of-age';
import { agreeToDeletion, cancelHouseholdDeletion } from '../households/delete-household';
import { leaveHousehold } from '../households/leave';
import { answerHeadRole } from '../households/succession';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { managedTestAccount, recordingLogger, settableFlags } from '../testing';
import type { PushDeliveryContext } from './push-context';
import { changeNotificationPreferences } from './preferences';
import { placeOf } from './testing';
import { deleteExpiredPushes, preparePush, pushSent, queueDuePushes } from './push-delivery';

// Deciding and recording each notification's push (ADR-0014 §3–§5, §7, clarifications), on a real
// database (TEST-11). Invented households, endpoints and keys (TEST-8).

let db: Database;
let close: () => Promise<void>;
let queue: JobQueue;
const logger = recordingLogger();
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const week = '2026-10-12';
/** A browser's P-256 public key and 16-byte secret, of the test's own, in base64url. */
const keys = {
  p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  auth: randomBytes(16).toString('base64url'),
};

/**
 * Ash Lane, with the dishes to do, and Robin, its head, signed in on a phone that has push on.
 * The scheduler drafts the week of 12 October on Thursday 8 October at 10:00 in Brussels, so Robin
 * has a notification whose push is due.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  const [robin] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.robin)),
  );
  const account = robin?.account;
  if (!account) throw new Error('No account');
  const phone = await signedIn(account);
  await draftPlan(h.scheduler, { week });
  const [notification] = await h.inIt((tx) => tx.select().from(notifications));
  if (!notification) throw new Error('No notification');
  const context: PushDeliveryContext = {
    db,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
  };
  const job = { household: h.householdId, notification: notification.id };
  return { h, account, phone, context, job };
};

let next = 0;
/** A device signed in to `account` until `expires`, with push on: its session and endpoint. */
const signedIn = async (account: string, expires = '2026-11-08T08:00:00Z') => {
  const [session] = await db
    .insert(sessions)
    .values({ userId: account, token: `token-${String(++next)}`, expiresAt: new Date(expires) })
    .returning({ id: sessions.id });
  if (!session) throw new Error('No session');
  const endpoint = `https://fcm.googleapis.com/fcm/send/device-${String(++next)}`;
  await db
    .insert(pushSubscriptions)
    .values({ accountId: account, sessionId: session.id, endpoint, ...keys });
  return { session: session.id, endpoint };
};

/** When the notification's push is due now, as stored. */
const dueAt = async (h: PlannedHousehold, id: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ at: notifications.pushAfter }).from(notifications).where(eq(notifications.id, id)),
  );
  return row?.at?.toISOString() ?? null;
};

const choose = (account: string, fields: Partial<typeof notificationPreferences.$inferInsert>) =>
  db.insert(notificationPreferences).values({
    accountId: account,
    channels: {},
    quietStart: '21:30',
    quietEnd: '07:30',
    emailFallback: true,
    version: 1,
    ...fields,
  });

/** Suspends `account`, as the operator does (ADR-0018 §8). */
const suspend = (account: string) =>
  db.insert(suspensions).values({
    accountId: account,
    reason: 'taken-over',
    caseNumber: '1',
    suspendedAt: new Date('2026-10-08T08:00:00Z'),
  });

/** Alex's occurrences in the plan, soonest first, to offer Robin. */
const alexs = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(eq(assignments.memberId, h.alex))
      .orderBy(assignments.windowStart),
  );

/** Alex is the household's last head, and leaves naming Robin head (ADR-0018 §2, clarification). */
const namesRobin = async (h: PlannedHousehold) => {
  await h.inIt(async (tx) => {
    await tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex));
    await tx.update(members).set({ role: 'adult' }).where(eq(members.id, h.robin));
  });
  const alex = { ...h.adult, member: { ...h.adult.member, role: 'head' as const } };
  expect(await leaveHousehold(alex, { shownAs: 'name', successor: h.robin })).toEqual({ ok: true });
  const [named] = await h.inIt((tx) =>
    tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(eq(notifications.kind, 'head.named')),
  );
  if (!named) throw new Error('Robin isn’t told');
  return { household: h.householdId, notification: named.id };
};

describe('queueDuePushes (ADR-0014 §7)', () => {
  it('queues each notification whose push is due, once, by its key', async () => {
    const { context, job } = await household();
    await queueDuePushes({ ...context, queue, logger });
    await queueDuePushes({ ...context, queue, logger });
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(
      waiting.filter((j) => j.data.notification === job.notification).map((j) => j.data),
    ).toEqual([job]);
  });

  it('queues none while push is switched off (ADR-0015 §4) or not offered', async () => {
    const { context, job } = await household();
    const off = { ...context, flags: settableFlags({ 'push-notifications': false }) };
    await queueDuePushes({ ...off, queue, logger });
    await queueDuePushes({ ...context, pushOffered: false, queue, logger });
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(waiting.filter((j) => j.data.notification === job.notification)).toEqual([]);
  });

  it('queues a naming as head in a household still in setup, which has no plans (ADR-0010 §3)', async () => {
    const h = await plannedHousehold(db, { started: null });
    const context = { db, clock: h.clock, flags: settableFlags() };
    const job = await namesRobin(h);
    await queueDuePushes({ ...context, pushOffered: true, queue, logger });
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(
      waiting.filter((j) => j.data.notification === job.notification).map((j) => j.data),
    ).toEqual([job]);
  });

  it('queues none from a household that closed (ADR-0018 §2, clarification)', async () => {
    const { h, context, job } = await household();
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    await queueDuePushes({ ...context, queue, logger });
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(waiting.filter((j) => j.data.notification === job.notification)).toEqual([]);
  });
});

describe('queueDuePushes after an error in one household (CODE-3)', () => {
  it('goes on to the others, logs it by the household’s ID, and fails at the end', async () => {
    const [one, two, three] = [await household(), await household(), await household()];
    const [first, last] = [one.h.householdId, two.h.householdId];
    // Whichever comes first, one that fails comes before another.
    const failing: Pick<JobQueue, 'send'> = {
      send: (...args: unknown[]) => {
        const { household: of } = args[1] as Jobs['notification-push'];
        if (of === first || of === last) throw new Error('Not queued.');
        return (queue.send as (...sent: unknown[]) => Promise<string | null>)(...args);
      },
    };
    const own = recordingLogger();
    const context = { ...three.context, queue: failing as JobQueue, logger: own };
    await expect(queueDuePushes(context)).rejects.toThrow(/^pushes\.failed: 2 of \d+ households$/);
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(waiting.map((j) => j.data)).toContainEqual(three.job);
    expect(own.lines.map(({ level, event }) => [level, event])).toEqual([
      ['error', 'pushes.failed'],
      ['error', 'pushes.failed'],
    ]);
    expect(new Set(own.lines.map(({ fields }) => fields.household))).toEqual(
      new Set([first, last]),
    );
  });
});

describe('preparePush (ADR-0014 §3–§5, §7)', () => {
  it('says who offers what', async () => {
    const { h, context } = await household();
    await publishPlan(h.scheduler, { week });
    // Monday 12 October, 10:00 in Brussels: Alex offers Robin one of their dishes.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.swapId, proposed.swapId)),
    );
    if (!row) throw new Error('No notification');
    const job = { household: h.householdId, notification: row.id };
    expect(await preparePush(context, job)).toMatchObject({
      about: { kind: 'swap.proposed', member: 'Alex', give: { name: 'Dishes' }, take: null },
    });
  });

  it.each([
    ['is sent none until a guardian chooses it', false],
    ['is sent one once a guardian chose it', true],
  ])('a child with a managed account and push on %s (§3)', async (_, chosen) => {
    const { h, account: guardian, context } = await household();
    const child = await managedTestAccount(db, { guardians: [guardian] });
    await signedIn(child);
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-03-02', accountId: child })
        .where(eq(members.id, h.alex)),
    );
    if (chosen) {
      const channels = {
        ...{ 'plan.published': 'push', reminders: 'app', 'plan.changed': 'app', swaps: 'app' },
        ...{ 'plan.drafted': 'app', approvals: 'app', head: 'app', 'came-of-age': 'app' },
        'daily-overview': 'app',
      };
      const times = { quietStart: '21:30', quietEnd: '07:30', overviewAt: '07:30' };
      const input = {
        ...{ ...channels, ...times, emailFallback: false },
        ...{ weekSummary: false, version: 0 },
      };
      const choosing = { db, clock: h.clock, account: child, guardian };
      expect(await changeNotificationPreferences(choosing, input)).toEqual({ ok: true });
    }
    await publishPlan(h.scheduler, { week });
    const [published] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.memberId, h.alex), eq(notifications.kind, 'plan.published'))),
    );
    if (!published) throw new Error('The child isn’t told');
    const push = await preparePush(context, {
      household: h.householdId,
      notification: published.id,
    });
    expect(push?.account).toBe(chosen ? child : undefined);
  });

  it('drops a push held in quiet hours for an offer that has closed since (clarification)', async () => {
    const { h, context } = await household();
    await publishPlan(h.scheduler, { week });
    // Monday 12 October, 22:00 in Brussels, in Robin's quiet hours: Alex offers Robin a dish.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T20:00:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.swapId, proposed.swapId)),
    );
    if (!row) throw new Error('No notification');
    const job = { household: h.householdId, notification: row.id };
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, row.id)).toBe('2026-10-13T05:30:00.000Z');
    // Overnight, Alex leaves, which closes the offer. Its push isn't sent as the quiet hours end:
    // it would ask nothing, and would show that Alex left (ADR-0018 §8).
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, row.id)).toBeNull();
  });

  it('drops a push held in quiet hours for an offer whose week ended overnight (ADR-0002 §5, clarification)', async () => {
    const { h, context } = await household();
    await publishPlan(h.scheduler, { week });
    // Sunday 18 October, 22:00 in Brussels, the week's last evening.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-18T20:00:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.swapId, proposed.swapId)),
    );
    if (!row) throw new Error('No notification');
    const job = { household: h.householdId, notification: row.id };
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, row.id)).toBe('2026-10-19T05:30:00.000Z');
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-19T05:30:00Z')));
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, row.id)).toBeNull();
  });

  it('holds an offer’s push that failed just before quiet hours, as only reminders go just into them (clarification)', async () => {
    const { h, account, context } = await household();
    await publishPlan(h.scheduler, { week });
    // Monday 12 October, 21:29 in Brussels, a minute before Robin's quiet hours.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T19:29:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    const proposed = await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    if (!proposed.ok) throw new Error(proposed.error);
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.swapId, proposed.swapId)),
    );
    if (!row) throw new Error('No notification');
    const job = { household: h.householdId, notification: row.id };
    const push = await preparePush(context, job);
    if (!push) throw new Error('No push');
    await pushSent(context, {
      ...job,
      account,
      place: push.place,
      outcomes: push.targets.map(({ endpoint }) => ({ endpoint, outcome: 'failed' })),
    });
    expect(await dueAt(h, row.id)).toBe('2026-10-12T19:34:00.000Z');
    h.clock.advance({ minutes: 5 });
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, row.id)).toBe('2026-10-13T05:30:00.000Z');
  });

  it('pushes a naming as head at once, and drops one held in quiet hours once answered', async () => {
    // Monday 12 October, 10:00 in Brussels: Alex leaves, naming Robin head.
    const sent = await household();
    sent.h.clock.advance(sent.h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
    expect(await preparePush(sent.context, await namesRobin(sent.h))).toMatchObject({
      about: { kind: 'head.named' },
    });
    // At 22:00, in Robin's quiet hours, it waits; Robin takes the role on before they end, so it
    // asks nothing any more and isn't pushed.
    const night = await household();
    night.h.clock.advance(night.h.clock.now().until(Temporal.Instant.from('2026-10-12T20:00:00Z')));
    const held = await namesRobin(night.h);
    expect(await preparePush(night.context, held)).toBeNull();
    expect(await dueAt(night.h, held.notification)).toBe('2026-10-13T05:30:00.000Z');
    expect(await answerHeadRole(night.h.head, { answer: 'take on' })).toEqual({ ok: true });
    night.h.clock.advance(night.h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    expect(await preparePush(night.context, held)).toBeNull();
    expect(await dueAt(night.h, held.notification)).toBeNull();
  });

  it('pushes that a head started deleting the household whatever they chose, until it is cancelled', async () => {
    const starting = async () => {
      const made = await household();
      const { h, account } = made;
      await choose(account, { channels: { head: 'app' } });
      h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
      await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
      const member = { ...h.adult.member, role: 'head' as const, twoFactor: true };
      const alex = { ...h.adult, member, recentSignIn: true };
      expect((await agreeToDeletion(alex, { step: 'start' })).ok).toBe(true);
      const [told] = await h.inIt((tx) =>
        tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(eq(notifications.kind, 'deletion.started')),
      );
      if (!told) throw new Error('Robin isn’t told');
      return { ...made, alex, job: { household: h.householdId, notification: told.id } };
    };
    const started = await starting();
    expect(await preparePush(started.context, started.job)).toMatchObject({
      about: { kind: 'deletion.started' },
    });
    const cancelled = await starting();
    expect(await cancelHouseholdDeletion(cancelled.alex)).toEqual({ ok: true });
    expect(await preparePush(cancelled.context, cancelled.job)).toBeNull();
  });

  it('pushes a changed plan once its 5 minutes are over, saying how many tasks (clarification)', async () => {
    const { h, context } = await household();
    await publishPlan(h.scheduler, { week });
    // Monday 12 October, 10:00 in Brussels: Alex can't this week, so Robin gets their dishes.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
    const left = (await alexs(h)).length;
    expect(await reportUnavailable(h.adult, { member: h.alex, lastDay: '2026-10-18' })).toEqual({
      ok: true,
    });
    const [changed] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.kind, 'plan.changed')),
    );
    if (!changed) throw new Error('No notification');
    expect(await dueAt(h, changed.id)).toBe('2026-10-12T08:05:00.000Z');
    h.clock.advance({ minutes: 5 });
    expect(
      await preparePush(context, { household: h.householdId, notification: changed.id }),
    ).toMatchObject({ about: { kind: 'plan.changed', count: left } });
  });

  it('sends nothing to a suspended account, also not after that is lifted (§2, clarification)', async () => {
    const { h, account, context, job } = await household();
    await suspend(account);
    expect(await preparePush(context, job)).toBeNull();
    await db.delete(suspensions).where(eq(suspensions.accountId, account));
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
  });

  it('gives the push to send to each of the member’s devices, once', async () => {
    const { h, account, phone, context, job } = await household();
    const laptop = await signedIn(account);
    const prepared = await preparePush(context, job);
    expect(prepared).toEqual({
      account,
      place: { id: expect.any(String) as unknown },
      culture: 'en-BE',
      targets: expect.arrayContaining([
        { endpoint: phone.endpoint, ...keys },
        { endpoint: laptop.endpoint, ...keys },
      ]) as unknown,
      household: 'Ash Lane',
      about: {
        kind: 'plan.drafted',
        week: { first: Temporal.PlainDate.from(week), last: Temporal.PlainDate.from('2026-10-18') },
      },
    });
    expect(prepared?.targets).toHaveLength(2);
    // Taken off the notification before it is sent, so it never goes twice.
    expect(await dueAt(h, job.notification)).toBeNull();
    expect(await preparePush(context, job)).toBeNull();
  });

  it.each(['leaves', 'loses their account'])(
    'gives none once the member %s while it is held, and it isn’t queued again',
    async (how) => {
      const { h, account, context, job } = await household();
      const queued = async () => {
        await queueDuePushes({ ...context, queue, logger });
        const jobs = await queue.fetch<Jobs['notification-push']>('notification-push', {
          batchSize: 100,
        });
        // Done, as the worker leaves them, so that the next tick may queue them again.
        for (const { id } of jobs) await queue.complete('notification-push', id);
        return jobs.filter((j) => j.data.notification === job.notification).length;
      };
      // 22:00 in Brussels, in the default quiet hours: it waits until 07:30.
      h.clock.advance({ hours: 12 });
      expect(await preparePush(context, job)).toBeNull();
      expect(await dueAt(h, job.notification)).toBe('2026-10-09T05:30:00.000Z');
      if (how === 'leaves') {
        // With work in a published plan, their profile stays, and so do their notifications.
        await publishPlan(h.scheduler, { week });
        const left = await leaveHousehold(h.head, { shownAs: 'former member', successor: h.alex });
        expect(left).toEqual({ ok: true });
      } else {
        await db.delete(accounts).where(eq(accounts.id, account));
      }
      h.clock.advance({ hours: 10 });
      expect(await queued()).toBe(1);
      expect(await preparePush(context, job)).toBeNull();
      expect(await dueAt(h, job.notification)).toBeNull();
      expect(await queued()).toBe(0);
      // The notification itself stays, for its 90 days.
      const kept = await h.inIt((tx) =>
        tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(eq(notifications.id, job.notification)),
      );
      expect(kept).toHaveLength(1);
    },
  );

  it('gives none to a member who chose no push, and none comes later', async () => {
    const { h, account, context, job } = await household();
    await choose(account, { channels: { 'plan.drafted': 'app' } });
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
  });

  it('gives a head that a child turned 18, unless they chose no push, and never another guardian', async () => {
    const { h, account, context } = await household();
    const alex = await h.inIt(async (tx) => {
      const [row] = await tx
        .select({ account: members.accountId })
        .from(members)
        .where(eq(members.id, h.alex));
      return row?.account;
    });
    if (!alex) throw new Error('No account');
    await signedIn(alex);
    /** A child of 18 today whom Alex guards becomes an adult: each one's notice, as a push job. */
    const grows = async (name: string) => {
      const { householdId } = h;
      const child = await h.inIt(async (tx) => {
        const [row] = await tx
          .insert(members)
          .values({ householdId, name, role: 'child', birthDate: '2008-10-08' })
          .returning({ id: members.id });
        if (!row) throw new Error('No child');
        await tx
          .insert(profileGuardians)
          .values({ householdId, memberId: row.id, accountId: alex });
        return row.id;
      });
      await makeGrownAdultsIn(context, householdId);
      const rows = await h.inIt((tx) =>
        tx
          .select({ id: notifications.id, to: notifications.memberId })
          .from(notifications)
          .where(eq(notifications.subjectId, child)),
      );
      const jobOf = (member: string) => {
        const row = rows.find(({ to }) => to === member);
        if (!row) throw new Error('Not told');
        return { household: householdId, notification: row.id };
      };
      return { robins: jobOf(h.robin), alexs: jobOf(h.alex) };
    };
    // On by default (ADR-0014 §2).
    const kim = await grows('Kim');
    expect(await preparePush(context, kim.robins)).toMatchObject({
      account,
      about: { kind: 'member.came-of-age', member: 'Kim' },
    });
    expect(await dueAt(h, kim.alexs.notification)).toBeNull();
    expect(await preparePush(context, kim.alexs)).toBeNull();
    // Switched off.
    await choose(account, { channels: { 'came-of-age': 'app' } });
    const lou = await grows('Lou');
    expect(await preparePush(context, lou.robins)).toBeNull();
    expect(await dueAt(h, lou.robins.notification)).toBeNull();
  });

  it('gives none without a device that has push on and is still signed in', async () => {
    const { h, account, phone, context, job } = await household();
    await db
      .update(sessions)
      .set({ expiresAt: new Date('2026-10-08T07:00:00Z') })
      .where(eq(sessions.userId, account));
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
    const [left] = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, phone.endpoint));
    expect(left).toBeDefined();
  });

  it('holds a push due in quiet hours until they end, in the household’s time zone', async () => {
    const { h, account, context, job } = await household();
    // 10:00 in Brussels falls in quiet hours from 09:00 to 11:15.
    await choose(account, { quietStart: '09:00', quietEnd: '11:15' });
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBe('2026-10-08T09:15:00.000Z');
    // Not before.
    h.clock.advance({ minutes: 74 });
    expect(await preparePush(context, job)).toBeNull();
    h.clock.advance({ minutes: 1 });
    expect(await preparePush(context, job)).toMatchObject({ about: { kind: 'plan.drafted' } });
  });

  it('drops a push a day after its notification (ADR-0014 §4, clarification)', async () => {
    const { h, context, job } = await household();
    h.clock.advance({ hours: 24 });
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
  });

  it('drops a sixth push on the household’s day, from any household', async () => {
    const { h, account, context, job } = await household();
    // Five already today in Brussels, the first just after its midnight.
    const times = ['2026-10-07T22:00:00Z', '2026-10-08T05:00:00Z', '2026-10-08T06:00:00Z'];
    times.push('2026-10-08T07:00:00Z', '2026-10-08T07:30:00Z');
    await db
      .insert(sentPushes)
      .values(times.map((at) => ({ accountId: account, sentAt: new Date(at) })));
    expect(await preparePush(context, job)).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
  });

  it('lets a fifth through, not counting yesterday’s', async () => {
    const { account, context, job } = await household();
    const times = ['2026-10-07T21:59:00Z', '2026-10-08T05:00:00Z', '2026-10-08T06:00:00Z'];
    times.push('2026-10-08T07:00:00Z', '2026-10-08T07:30:00Z');
    await db
      .insert(sentPushes)
      .values(times.map((at) => ({ accountId: account, sentAt: new Date(at) })));
    expect(await preparePush(context, job)).toMatchObject({ about: { kind: 'plan.drafted' } });
  });

  it('gives none while push is switched off (ADR-0015 §4) or not offered, and none comes once it is on again', async () => {
    const { h, context, job } = await household();
    expect(
      await preparePush({ ...context, flags: settableFlags({ 'push-notifications': false }) }, job),
    ).toBeNull();
    expect(await dueAt(h, job.notification)).toBeNull();
    expect(await preparePush(context, job)).toBeNull();

    const other = await household();
    expect(await preparePush({ ...other.context, pushOffered: false }, other.job)).toBeNull();
    expect(await dueAt(other.h, other.job.notification)).toBeNull();
  });

  it('gives nothing for a notification that is gone, such as with its draft', async () => {
    const { h, context, job } = await household();
    await h.away('2026-10-12', '2026-10-18');
    await draftPlan(h.head, { week });
    expect(await preparePush(context, job)).toBeNull();
  });
});

describe('pushSent (ADR-0014 §4, §7)', () => {
  it('keeps when a push was sent, for the ceiling, and nothing else', async () => {
    const { account, phone, context, job } = await household();
    const prepared = await preparePush(context, job);
    await pushSent(context, {
      ...job,
      account,
      place: placeOf(prepared),
      outcomes: [{ endpoint: phone.endpoint, outcome: 'sent' }],
    });
    const kept = await db.select().from(sentPushes).where(eq(sentPushes.accountId, account));
    expect(kept.map((row) => row.sentAt.toISOString())).toEqual(['2026-10-08T08:00:00.000Z']);
  });

  it('deletes a subscription the push service no longer knows', async () => {
    const { account, phone, context, job } = await household();
    const laptop = await signedIn(account);
    const prepared = await preparePush(context, job);
    await pushSent(context, {
      ...job,
      account,
      place: placeOf(prepared),
      outcomes: [
        { endpoint: phone.endpoint, outcome: 'gone' },
        { endpoint: laptop.endpoint, outcome: 'sent' },
      ],
    });
    const left = await db
      .select({ endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.accountId, account));
    expect(left).toEqual([{ endpoint: laptop.endpoint }]);
  });

  it('does nothing for an account deleted while it was being sent', async () => {
    const { h, account, phone, context, job } = await household();
    const prepared = await preparePush(context, job);
    await h.inIt(async (tx) => {
      await tx.delete(notifications);
      await tx.delete(accounts).where(eq(accounts.id, account));
    });
    for (const outcome of ['sent', 'failed', 'gone'] as const) {
      const outcomes = [{ endpoint: phone.endpoint, outcome }];
      await pushSent(context, { ...job, account, place: placeOf(prepared), outcomes });
    }
    expect(await h.inIt((tx) => tx.select().from(notifications))).toEqual([]);
  });

  it('tries again in 5 minutes when no device took it', async () => {
    const { h, account, phone, context, job } = await household();
    const prepared = await preparePush(context, job);
    await pushSent(context, {
      ...job,
      account,
      place: placeOf(prepared),
      outcomes: [{ endpoint: phone.endpoint, outcome: 'failed' }],
    });
    expect(await dueAt(h, job.notification)).toBe('2026-10-08T08:05:00.000Z');
    expect(await db.select().from(sentPushes).where(eq(sentPushes.accountId, account))).toEqual([]);
  });

  it('gives its place in the ceiling back when its notification went meanwhile, as with its draft', async () => {
    const { h, account, phone, context, job } = await household();
    const place = placeOf(await preparePush(context, job));
    // Another's, which stays.
    const later = new Date('2026-10-08T08:01:00Z');
    await db.insert(sentPushes).values({ accountId: account, sentAt: later });
    await h.inIt((tx) => tx.delete(notifications).where(eq(notifications.id, job.notification)));
    await pushSent(context, {
      ...job,
      account,
      place,
      outcomes: [{ endpoint: phone.endpoint, outcome: 'failed' }],
    });
    const kept = await db.select().from(sentPushes).where(eq(sentPushes.accountId, account));
    expect(kept.map((row) => row.sentAt)).toEqual([later]);
  });
});

describe('deleteExpiredPushes (ADR-0012 §2, clarification)', () => {
  it('forgets when pushes were sent, two days on', async () => {
    const { account, context } = await household();
    await db.insert(sentPushes).values([
      { accountId: account, sentAt: new Date('2026-10-06T07:59:00Z') },
      { accountId: account, sentAt: new Date('2026-10-06T08:00:00Z') },
    ]);
    await deleteExpiredPushes(context);
    const kept = await db.select().from(sentPushes).where(eq(sentPushes.accountId, account));
    expect(kept.map((row) => row.sentAt.toISOString())).toEqual(['2026-10-06T08:00:00.000Z']);
  });
});
