import { createECDH, randomBytes } from 'node:crypto';
import {
  accounts,
  assignments,
  households,
  members,
  notificationPreferences,
  notifications,
  pushSubscriptions,
  sessions,
  unsubscribeTokens,
  suspensions,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { testDatabase, startTestQueue } from '@householdr/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftPlan } from '../plans/draft-plan';
import { agreeToDeletion } from '../households/delete-household';
import { leaveHousehold } from '../households/leave';
import { answerHeadRole } from '../households/succession';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { lockWaits, recordingLogger, settableFlags } from '../testing';
import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type MorningEmailContext,
} from './morning-email';
import { savedOf } from './preferences';
import { unsubscribe, unsubscribeLinkWorks } from './unsubscribe';

// Deciding each member's morning e-mail from a household (ADR-0014 §3, §5, clarification), on a
// real database (TEST-11). Invented households and addresses (TEST-8).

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
const days = { first: Temporal.PlainDate.from(week), last: Temporal.PlainDate.from('2026-10-18') };
/** Friday 9 October 2026, 07:30 in Brussels, as the default quiet hours end. */
const friday = Temporal.Instant.from('2026-10-09T05:30:00Z');

/**
 * Ash Lane, with the dishes to do. On Thursday 8 October at 10:00 in Brussels, the scheduler drafts
 * the week of 12 October, which Robin, its head, hears of, and then publishes it, which Robin and
 * Alex hear of. Neither has push.
 */
const household = async () => {
  const h = await plannedHousehold(db);
  await h.task('Dishes', 20, 'daily', '2026-10-08');
  await draftPlan(h.scheduler, { week });
  // A minute apart, so the two notifications come in a fixed order.
  h.clock.advance({ minutes: 1 });
  await publishPlan(h.scheduler, { week });
  const [robin] = await h.inIt((tx) =>
    tx
      .select({ account: members.accountId, email: accounts.email })
      .from(members)
      .innerJoin(accounts, eq(accounts.id, members.accountId))
      .where(eq(members.id, h.robin)),
  );
  if (!robin?.account) throw new Error('No account');
  const context: MorningEmailContext = {
    db,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
  };
  const job = { household: h.householdId, member: h.robin };
  return { h, account: robin.account, email: robin.email, context, job };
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

/** Makes `account` a child's managed one (ADR-0010 §7). */
const manage = (account: string) =>
  db
    .update(accounts)
    .set({ managed: true, birthDate: '2014-03-02', email: `${account}@managed.invalid` })
    .where(eq(accounts.id, account));

/** Until when the member's notifications may go in a morning e-mail, as stored, oldest first. */
const emailAfter = async (h: PlannedHousehold, member: string) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ after: notifications.emailAfter })
      .from(notifications)
      .where(eq(notifications.memberId, member))
      .orderBy(notifications.at, notifications.kind),
  );
  return rows.map(({ after }) => after?.toISOString() ?? null);
};

const waitingFor = async (household: string) => {
  const jobs = await queue.fetch<Jobs['morning-email']>('morning-email', { batchSize: 100 });
  return jobs.filter((j) => j.data.household === household).map((j) => j.data);
};

/** Alex's occurrences in the plan, soonest first, to offer Robin. */
const alexs = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({ id: assignments.id })
      .from(assignments)
      .where(eq(assignments.memberId, h.alex))
      .orderBy(assignments.windowStart),
  );

/** Alex, made the last head, leaves naming Robin head. */
const namesRobin = async (h: PlannedHousehold) => {
  await h.inIt(async (tx) => {
    await tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex));
    await tx.update(members).set({ role: 'adult' }).where(eq(members.id, h.robin));
  });
  const alex = { ...h.adult, member: { ...h.adult.member, role: 'head' as const } };
  expect(await leaveHousehold(alex, { shownAs: 'name', successor: h.robin })).toEqual({ ok: true });
};

describe('queueDueEmails (ADR-0014 §5, clarification)', () => {
  it('queues each member’s e-mail once their quiet hours end, once, by its key', async () => {
    const { h, context } = await household();
    await queueDueEmails({ ...context, queue, logger });
    expect(await waitingFor(h.householdId)).toEqual([]);
    h.clock.advance(h.clock.now().until(friday));
    await queueDueEmails({ ...context, queue, logger });
    await queueDueEmails({ ...context, queue, logger });
    const waiting = await waitingFor(h.householdId);
    expect(waiting).toContainEqual({ household: h.householdId, member: h.robin });
    expect(waiting.filter((j) => j.member === h.robin)).toHaveLength(1);
  });

  it('queues one for a naming as head in a household still in setup, which has no plans (ADR-0010 §3)', async () => {
    const h = await plannedHousehold(db, { started: null });
    const context = { db, clock: h.clock, flags: settableFlags() };
    await namesRobin(h);
    // Robin has no device with push, so it waits for the end of their quiet hours on Friday.
    h.clock.advance(h.clock.now().until(friday));
    await queueDueEmails({ ...context, pushOffered: true, queue, logger });
    expect(await waitingFor(h.householdId)).toEqual([
      { household: h.householdId, member: h.robin },
    ]);
  });

  it('puts a plan changed just before quiet hours end in the next morning’s e-mail, once', async () => {
    const { h, context } = await household();
    const alex = { household: h.householdId, member: h.alex };
    // Tuesday 13 October, 07:27 in Brussels: Robin gives Alex one of theirs. Its 5 minutes end
    // after the quiet hours do, at 07:30, when Alex's e-mail of the day goes.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T05:27:00Z')));
    const [robins] = await h.inIt((tx) =>
      tx
        .select({ id: assignments.id, version: assignments.version })
        .from(assignments)
        .where(eq(assignments.memberId, h.robin)),
    );
    if (!robins) throw new Error('Robin has nothing');
    const moved = await moveAssignment(h.head, {
      ...robins,
      assignment: robins.id,
      member: h.alex,
    });
    expect(moved).toEqual({ ok: true });
    h.clock.advance({ minutes: 3 });
    // The e-mail of the day leaves it out; the plan published days ago is too old to send.
    expect(await prepareMorningEmail(context, alex)).toBeNull();
    // Once its 5 minutes are over, it makes no second e-mail that morning.
    h.clock.advance({ minutes: 3 });
    await queueDueEmails({ ...context, queue, logger });
    expect((await waitingFor(h.householdId)).filter((j) => j.member === h.alex)).toEqual([]);
    // It comes the next morning, less than a day after its 5 minutes ended.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-14T05:30:00Z')));
    await queueDueEmails({ ...context, queue, logger });
    expect(await waitingFor(h.householdId)).toContainEqual(alex);
    const next = await prepareMorningEmail(context, alex);
    expect(next?.notifications.map(({ kind }) => kind)).toEqual(['plan.changed']);
  });

  it('waits for the quiet hours each member chose', async () => {
    const { h, account, context } = await household();
    await choose(account, { quietStart: '22:00', quietEnd: '06:45' });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-09T04:45:00Z')));
    await queueDueEmails({ ...context, queue, logger });
    expect(await waitingFor(h.householdId)).toEqual([
      { household: h.householdId, member: h.robin },
    ]);
  });

  it('queues none while the morning e-mail is switched off (ADR-0015 §4)', async () => {
    const { h, context } = await household();
    h.clock.advance(h.clock.now().until(friday));
    await queueDueEmails({
      ...context,
      flags: settableFlags({ 'morning-email': false }),
      queue,
      logger,
    });
    expect(await waitingFor(h.householdId)).toEqual([]);
  });

  it('queues none from a household that closed (ADR-0018 §2, clarification)', async () => {
    const { h, context } = await household();
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    h.clock.advance(h.clock.now().until(friday));
    await queueDueEmails({ ...context, queue, logger });
    expect(await waitingFor(h.householdId)).toEqual([]);
  });
});

describe('queueDueEmails after an error in one household (CODE-3)', () => {
  it('goes on to the others, logs it by the household’s ID, and fails at the end', async () => {
    const [one, two, three] = [await household(), await household(), await household()];
    // Whichever comes first, one that fails comes before another.
    const zone = (h: PlannedHousehold, timeZone: string) =>
      h.inIt((tx) => tx.update(households).set({ timeZone }));
    for (const { h } of [one, two]) await zone(h, 'No/Such_Zone');
    three.h.clock.advance(three.h.clock.now().until(friday));
    const own = recordingLogger();
    await expect(queueDueEmails({ ...three.context, queue, logger: own })).rejects.toThrow(
      /^morning-emails\.failed: 2 of \d+ households$/,
    );
    for (const { h } of [one, two]) await zone(h, 'Europe/Brussels');
    expect(await waitingFor(three.h.householdId)).toContainEqual(three.job);
    expect(own.lines.map(({ level, event }) => [level, event])).toEqual([
      ['error', 'morning-emails.failed'],
      ['error', 'morning-emails.failed'],
    ]);
    expect(new Set(own.lines.map(({ fields }) => fields.household))).toEqual(
      new Set([one.h.householdId, two.h.householdId]),
    );
  });
});

describe('prepareMorningEmail (ADR-0014 §3, §5, clarification)', () => {
  it('says who offers what', async () => {
    const { h, context, job } = await household();
    // Monday 12 October, 10:00 in Brussels: Alex offers Robin one of their dishes. Robin has
    // no push, so it falls back to e-mail (ADR-0014 §2, §5).
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    expect((await prepareMorningEmail(context, job))?.notifications).toEqual([
      {
        kind: 'swap.proposed',
        week: days,
        member: 'Alex',
        give: { name: 'Dishes' },
        take: null,
        applies: true,
      },
    ]);
  });

  it('leaves out an offer that has closed since, as its push would be (clarification)', async () => {
    const { h, context, job } = await household();
    // Monday 12 October, 10:00 in Brussels: Alex offers Robin a dish, then leaves that night.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
    const [first] = await alexs(h);
    if (!first) throw new Error('Alex has nothing');
    await proposeSwap(h.adult, { from: h.alex, give: first.id, to: h.robin });
    h.clock.advance({ hours: 12 });
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    expect(await prepareMorningEmail(context, job)).toBeNull();
  });

  it('e-mails a naming as head to a member without push, unless they answered it since', async () => {
    /** Monday 12 October, 10:00 in Brussels: Alex, the last head, leaves naming Robin head. */
    const named = async () => {
      const made = await household();
      const { h } = made;
      h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
      await namesRobin(h);
      return made;
    };
    // Robin has no device with push, so it falls back to the next morning's e-mail (§5).
    const told = await named();
    told.h.clock.advance(told.h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    expect(await prepareMorningEmail(told.context, told.job)).toMatchObject({
      notifications: [{ kind: 'head.named' }],
    });
    // Taken on the same day, it asks nothing any more, so it isn't e-mailed.
    const answered = await named();
    expect(await answerHeadRole(answered.h.head, { answer: 'take on' })).toEqual({ ok: true });
    answered.h.clock.advance(
      answered.h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')),
    );
    expect(await prepareMorningEmail(answered.context, answered.job)).toBeNull();
  });

  it('e-mails that a head started deleting the household whatever they chose, until they agreed', async () => {
    const starting = async () => {
      const made = await household();
      const { h, account } = made;
      await choose(account, { channels: { head: 'app' }, emailFallback: false });
      h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-12T08:00:00Z')));
      await h.inIt(async (tx) => {
        await tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex));
        // Sam, a third head, so that the household stays open when Robin agrees.
        await tx.insert(members).values({ householdId: h.householdId, name: 'Sam', role: 'head' });
      });
      const member = { ...h.adult.member, role: 'head' as const, twoFactor: true };
      const alex = { ...h.adult, member, recentSignIn: true };
      expect((await agreeToDeletion(alex, { step: 'start' })).ok).toBe(true);
      return made;
    };
    const nextMorning = ({ h }: { h: PlannedHousehold }) => {
      h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-13T05:30:00Z')));
    };
    const told = await starting();
    nextMorning(told);
    expect(await prepareMorningEmail(told.context, told.job)).toMatchObject({
      notifications: [{ kind: 'deletion.started' }],
    });
    const agreed = await starting();
    const robin = { ...agreed.h.head, recentSignIn: true };
    expect(await agreeToDeletion(robin, { step: 'confirm' })).toEqual({ ok: true, closed: false });
    nextMorning(agreed);
    expect(await prepareMorningEmail(agreed.context, agreed.job)).toBeNull();
  });

  it('sends nothing to a suspended account, also not after that is lifted (§2, clarification)', async () => {
    const { h, account, context, job } = await household();
    await suspend(account);
    h.clock.advance(h.clock.now().until(friday));
    expect(await prepareMorningEmail(context, job)).toBeNull();
    await db.delete(suspensions).where(eq(suspensions.accountId, account));
    expect(await prepareMorningEmail(context, job)).toBeNull();
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);
  });

  it('sends nothing to a managed account, which has no address of its own (§3, clarification)', async () => {
    const { h, account, context, job } = await household();
    await manage(account);
    h.clock.advance(h.clock.now().until(friday));
    expect(await prepareMorningEmail(context, job)).toBeNull();
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);
  });

  it('says what the member gets by e-mail, in the order it came, to the address they sign in with, once', async () => {
    const { h, account, email, context, job } = await household();
    await choose(account, { channels: { 'plan.drafted': 'email' } });
    h.clock.advance(h.clock.now().until(friday));
    const prepared = await prepareMorningEmail(context, job);
    expect(prepared).toEqual({
      to: email,
      culture: 'en-BE',
      household: 'Ash Lane',
      timeZone: 'Europe/Brussels',
      day: Temporal.PlainDate.from('2026-10-09'),
      reminders: [],
      summaries: [],
      notifications: [
        { kind: 'plan.drafted', week: days },
        { kind: 'plan.published', week: days },
      ],
      taken: expect.any(Array) as unknown,
      listed: [],
      overview: false,
      unsubscribe: expect.any(String) as unknown,
    });
    expect(prepared?.taken).toHaveLength(2);
    // Taken off the notifications before it is sent, so it never goes twice.
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);
    expect(await prepareMorningEmail(context, job)).toBeNull();
  });

  it('e-mails a member without push what would have been pushed, where the catalogue says so', async () => {
    // By default, both are pushed; only the published plan falls back to e-mail (ADR-0014 §2).
    const { h, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const prepared = await prepareMorningEmail(context, job);
    expect(prepared?.notifications).toEqual([{ kind: 'plan.published', week: days }]);
    // The draft's went too, with no e-mail of its own.
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);
  });

  it('gives none before the member’s quiet hours end, and takes nothing', async () => {
    const { h, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday.subtract({ minutes: 1 })));
    expect(await prepareMorningEmail(context, job)).toBeNull();
    expect(await emailAfter(h, h.robin)).toEqual([
      '2026-10-08T08:00:00.000Z',
      '2026-10-08T08:01:00.000Z',
    ]);
    h.clock.advance({ minutes: 1 });
    expect(await prepareMorningEmail(context, job)).not.toBeNull();
  });

  it('gives none to a member whose push works, or who turned the fallback off', async () => {
    const { h, account, context, job } = await household();
    const [session] = await db
      .insert(sessions)
      .values({
        userId: account,
        token: `token-${crypto.randomUUID()}`,
        expiresAt: new Date('2026-11-08T08:00:00Z'),
      })
      .returning({ id: sessions.id });
    if (!session) throw new Error('No session');
    await db.insert(pushSubscriptions).values({
      accountId: account,
      sessionId: session.id,
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    });
    h.clock.advance(h.clock.now().until(friday));
    expect(await prepareMorningEmail(context, job)).toBeNull();
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);

    const other = await household();
    await choose(other.account, { emailFallback: false });
    other.h.clock.advance(other.h.clock.now().until(friday));
    expect(await prepareMorningEmail(other.context, other.job)).toBeNull();
  });

  it('falls back to e-mail while push isn’t released or offered', async () => {
    const { h, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const prepared = await prepareMorningEmail({ ...context, pushOffered: false }, job);
    expect(prepared?.notifications).toEqual([{ kind: 'plan.published', week: days }]);
  });

  it('gives a child none (ADR-0014 §3)', async () => {
    const { h, context } = await household();
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-05-01' })
        .where(eq(members.id, h.alex)),
    );
    h.clock.advance(h.clock.now().until(friday));
    const job = { household: h.householdId, member: h.alex };
    expect(await prepareMorningEmail(context, job)).toBeNull();
  });

  it('leaves out a notification a day old by then (ADR-0014 §4–§5, clarifications)', async () => {
    const { h, context, job } = await household();
    h.clock.advance({ hours: 24 });
    expect(await prepareMorningEmail(context, job)).toBeNull();
    expect(await emailAfter(h, h.robin)).toEqual([null, null]);
  });

  it('gives none while it is switched off, and none comes once it is on again (ADR-0015 §4)', async () => {
    const { h, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    expect(
      await prepareMorningEmail(
        { ...context, flags: settableFlags({ 'morning-email': false }) },
        job,
      ),
    ).toBeNull();
    expect(await prepareMorningEmail(context, job)).toBeNull();
  });

  it('gives nothing for notifications that are gone, such as with their draft', async () => {
    const { h, context, job } = await household();
    await h.inIt((tx) => tx.delete(notifications));
    h.clock.advance(h.clock.now().until(friday));
    expect(await prepareMorningEmail(context, job)).toBeNull();
  });
});

describe('morningEmailFailed (ADR-0014 §7)', () => {
  it('gives the notifications back, for an e-mail 5 minutes on', async () => {
    const { h, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const prepared = await prepareMorningEmail(context, job);
    if (!prepared) throw new Error('No e-mail');
    await morningEmailFailed(context, { ...prepared, ...job });
    expect(await emailAfter(h, h.robin)).toEqual([null, '2026-10-09T05:35:00.000Z']);
    const robins = async () =>
      (await waitingFor(h.householdId)).filter((j) => j.member === h.robin);
    h.clock.advance({ minutes: 4 });
    await queueDueEmails({ ...context, queue, logger });
    expect(await robins()).toEqual([]);
    h.clock.advance({ minutes: 1 });
    await queueDueEmails({ ...context, queue, logger });
    expect(await robins()).toEqual([job]);
    expect(await prepareMorningEmail(context, job)).toMatchObject({
      notifications: [{ kind: 'plan.published', week: days }],
    });
  });
});

describe('the one-click unsubscribe (ADR-0014 §6, ADR-0017 §4, clarifications)', () => {
  it('waits for a change of the account that drops its links, before touching any', async () => {
    const { h, account, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const address = `new-${account}@example.org`;
    // An expired link of the account, which goes as the new one is made.
    await db
      .insert(unsubscribeTokens)
      .values({ tokenHash: 'expired', accountId: account, expiresAt: new Date(0) });
    const changing = await db.$client.connect();
    let preparing;
    try {
      // As confirming a new address does: the account, and then its links.
      await changing.query('begin');
      await changing.query('select from auth.accounts where id = $1 for update', [account]);
      preparing = prepareMorningEmail(context, job);
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
      await changing.query('update auth.accounts set email = $2 where id = $1', [account, address]);
      await changing.query('delete from auth.unsubscribe_tokens where account_id = $1', [account]);
      await changing.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      changing.release(true);
    }
    const prepared = await preparing;
    // The e-mail and its link are both for the address as it is now.
    expect(prepared?.to).toBe(address);
    expect(await unsubscribeLinkWorks({ db, clock: h.clock }, prepared?.unsubscribe)).toBe(true);
  });

  it('leaves expired links that another change holds for the next time', async () => {
    const { h, account, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const hashes = ['expired-held', 'expired-free'];
    await db
      .insert(unsubscribeTokens)
      .values(
        hashes.map((tokenHash) => ({ tokenHash, accountId: account, expiresAt: new Date(0) })),
      );
    const left = async () =>
      (await db.select({ hash: unsubscribeTokens.tokenHash }).from(unsubscribeTokens))
        .map(({ hash }) => hash)
        .filter((hash) => hashes.includes(hash));
    const holding = await db.$client.connect();
    try {
      await holding.query('begin');
      await holding.query('select from auth.unsubscribe_tokens where token_hash = $1 for update', [
        'expired-held',
      ]);
      expect((await prepareMorningEmail(context, job))?.unsubscribe).toBeDefined();
      expect(await left()).toEqual(['expired-held']);
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
  });

  it('turns every e-mail choice off, once, with the token its e-mail came with', async () => {
    const { h, account, context, job } = await household();
    await choose(account, { channels: { 'plan.drafted': 'email' } });
    h.clock.advance(h.clock.now().until(friday));
    const prepared = await prepareMorningEmail(context, job);
    const token = prepared?.unsubscribe;
    const links = { db, clock: h.clock };
    // Opening the link changes nothing: mail filters open links too.
    expect(await unsubscribeLinkWorks(links, token)).toBe(true);
    expect((await savedOf(db, account)).channels['plan.drafted']).toBe('email');
    expect(await unsubscribe(links, token)).toEqual({ ok: true });
    const saved = await savedOf(db, account);
    expect(saved.channels).toEqual({
      'plan.drafted': 'app',
      approvals: 'push',
      head: 'push',
      'came-of-age': 'push',
      'plan.published': 'push',
      reminders: 'push',
      'daily-overview': 'app',
      'plan.changed': 'push',
      swaps: 'push',
    });
    expect(saved.emailFallback).toBe(false);
    // It works once.
    expect(await unsubscribeLinkWorks(links, token)).toBe(false);
    expect(await unsubscribe(links, token)).toEqual({ ok: false, error: 'expired' });
  });

  it('stops working with the address it was sent to, also while it is being used', async () => {
    // Without choices of its own yet, the account's first ones are written here.
    for (const saved of [false, true]) {
      const { h, account, context, job } = await household();
      if (saved) await choose(account, { channels: { 'plan.drafted': 'email' } });
      h.clock.advance(h.clock.now().until(friday));
      const token = (await prepareMorningEmail(context, job))?.unsubscribe;
      const before = await savedOf(db, account);
      const drop = 'delete from auth.unsubscribe_tokens where account_id = $1';
      const changing = await db.$client.connect();
      let using;
      try {
        // As confirming a new address does: the account, and then its links.
        await changing.query('begin');
        await changing.query('select from auth.accounts where id = $1 for update', [account]);
        if (saved) await changing.query(drop, [account]);
        using = unsubscribe({ db, clock: h.clock }, token);
        await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(1);
        if (!saved) await changing.query(drop, [account]);
        await changing.query('commit');
      } finally {
        // Never back into the pool, in case its transaction is still open.
        changing.release(true);
      }
      expect(await using).toEqual({ ok: false, error: 'expired' });
      expect(await savedOf(db, account)).toEqual(before);
    }
  });

  it('works for one of two presses at once', async () => {
    const { h, account, context, job } = await household();
    h.clock.advance(h.clock.now().until(friday));
    const token = (await prepareMorningEmail(context, job))?.unsubscribe;
    const holding = await db.$client.connect();
    let both;
    try {
      await holding.query('begin');
      await holding.query('select from auth.accounts where id = $1 for update', [account]);
      both = Promise.all([1, 2].map(() => unsubscribe({ db, clock: h.clock }, token)));
      await expect.poll(() => lockWaits(db), { timeout: 4_000 }).toBe(2);
      await holding.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      holding.release(true);
    }
    const results = await both;
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({ ok: false, error: 'expired' });
    expect((await savedOf(db, account)).emailFallback).toBe(false);
  });

  it('works for at least 30 days from its e-mail, until that day ends in UTC, and never made up', async () => {
    const { h, account, context, job } = await household();
    await choose(account, { channels: { 'plan.drafted': 'email' } });
    h.clock.advance(h.clock.now().until(friday));
    const token = (await prepareMorningEmail(context, job))?.unsubscribe;
    const links = { db, clock: h.clock };
    const [stored] = await db
      .select({ expiresAt: unsubscribeTokens.expiresAt })
      .from(unsubscribeTokens)
      .where(eq(unsubscribeTokens.accountId, account));
    expect(stored?.expiresAt.toISOString()).toBe('2026-11-09T00:00:00.000Z');
    h.clock.advance({ hours: 30 * 24 });
    expect(await unsubscribeLinkWorks(links, token)).toBe(true);
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-11-08T23:59:59.999Z')));
    expect(await unsubscribeLinkWorks(links, token)).toBe(true);
    h.clock.advance({ milliseconds: 1 });
    expect(await unsubscribe(links, token)).toEqual({ ok: false, error: 'expired' });
    expect(await unsubscribe(links, 'made-up')).toEqual({ ok: false, error: 'expired' });
    expect(await unsubscribe(links, undefined)).toEqual({ ok: false, error: 'expired' });
  });
});
