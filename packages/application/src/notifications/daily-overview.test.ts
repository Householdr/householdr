import { createECDH, randomBytes } from 'node:crypto';
import {
  assignments,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  pushSubscriptions,
  sentPushes,
  sessions,
  tasks,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, eq, isNotNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { endUnavailable, reportUnavailable } from '../availability/unavailability';
import { flagsFor } from '../flags/values';
import { leaveHousehold } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { publishPlan } from '../plans/publish-plan';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from '../plans/testing';
import type { Flags } from '../ports';
import { addTask } from '../tasks/add-task';
import { managedTestAccount, recordingLogger, settableFlags } from '../testing';
import { writeDueOverviews } from './daily-overview';
import { householdNotifications } from './household-notifications';
import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type PreparedEmail,
} from './morning-email';
import { preparePush } from './push-delivery';

// The daily overview (ADR-0014 §2, §5, clarifications), on a real database (TEST-11). Invented
// households, endpoints and keys (TEST-8). Times are Brussels', two hours ahead of UTC.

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

/** The households of the test that runs. */
const opened: PlannedHousehold[] = [];
afterEach(() => closeHouseholds(opened));

const week = '2026-10-12';
const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const goTo = (h: PlannedHousehold, time: string) => {
  h.clock.advance(h.clock.now().until(local(time)));
};

/**
 * Ash Lane, whose week of 12 October is published on Thursday 8 October, 10:00: the dishes every day
 * and Paint from Monday 18:00 to Wednesday 12:00, all Robin's, its head, as Alex has a share of 0.
 */
const household = async (on = true) => {
  const h = await plannedHousehold(db);
  opened.push(h);
  await h.task('Dishes', 20, 'daily', week);
  const paint = await addTask(h.head, {
    ...{ name: 'Paint', duration: 30, frequency: 'weekly', start: week, onMiss: 'lapse' },
    ...{ when: 'set', fromDay: 0, fromTime: '18:00', toDay: 2, toTime: '12:00' },
  });
  if (!paint.ok) throw new Error(`Not added: ${paint.error}`);
  await h.share(h.alex, 0);
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  const context = {
    db,
    clock: h.clock,
    flags: settableFlags({ 'daily-overview': on }),
    pushOffered: true,
    logger: recordingLogger(),
  };
  return { h, context };
};
type Context = Awaited<ReturnType<typeof household>>['context'];

/** The daily overview released for `household` alone, and no reminders. */
const onlyFor = (household: string): Flags => ({
  isOn: (flag, asked) =>
    flag === 'daily-overview'
      ? asked === household
      : settableFlags({ reminders: false }).isOn(flag),
});

/** The overviews in `h`, oldest first: whose, and how many tasks each counts. */
const overviews = async (h: PlannedHousehold) => {
  const rows = await h.inIt((tx) =>
    tx
      .select()
      .from(notifications)
      .where(eq(notifications.kind, 'daily.overview'))
      .orderBy(notifications.at),
  );
  return rows.map(({ memberId, reminded }) => [memberId, reminded?.length]);
};

/** The overviews in `h` once the tick has run at `time`. */
const tickedAt = async (h: PlannedHousehold, context: Context, time: string) => {
  goTo(h, time);
  await writeDueOverviews(context);
  return overviews(h);
};

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

type Channel = 'app' | 'push' | 'email' | 'push-and-email';
const choose = async (
  h: PlannedHousehold,
  channel: Channel,
  fields: Partial<typeof notificationPreferences.$inferInsert> = {},
) =>
  db.insert(notificationPreferences).values({
    accountId: await accountOf(h, h.robin),
    channels: { 'daily-overview': channel, reminders: 'app', 'plan.published': 'app' },
    quietStart: '21:30',
    quietEnd: '07:30',
    emailFallback: false,
    version: 1,
    ...fields,
  });

/** Gives all of the occurrences of `day` to `member`, or to nobody, telling nobody. */
const giveDay = (h: PlannedHousehold, day: string, member: string | null) =>
  h.inIt(async (tx) => {
    const rows = await tx
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .where(eq(occurrences.date, day));
    const given = member
      ? { memberId: member }
      : { memberId: null, cost: null, reason: null, unassignedCause: 'nobody eligible' as const };
    for (const { id } of rows) {
      await tx.update(assignments).set(given).where(eq(assignments.id, id));
    }
  });

/** Everything of `day` is done, as stored. */
const doDay = (h: PlannedHousehold, day: string) =>
  h.inIt((tx) => tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.date, day)));

describe('the daily overview (ADR-0014 §2, clarification)', () => {
  it('comes once a day at 07:30, with what is dated today and what has a window in it', async () => {
    const { h, context } = await household();
    expect(await tickedAt(h, context, '2026-10-12T07:29')).toEqual([]);
    expect(await tickedAt(h, context, '2026-10-12T07:30')).toEqual([[h.robin, 2]]);
    expect(await tickedAt(h, context, '2026-10-12T07:31')).toHaveLength(1);
    // Paint began the day before; on Thursday only the dishes are left.
    expect(await tickedAt(h, context, '2026-10-13T07:30')).toHaveLength(2);
    expect(await tickedAt(h, context, '2026-10-15T07:30')).toEqual([
      [h.robin, 2],
      [h.robin, 2],
      [h.robin, 1],
    ]);
    const listed = await householdNotifications({ ...h.head, flags: context.flags });
    expect(listed.ok && listed.notifications[0]?.about).toEqual({
      kind: 'daily.overview',
      count: 1,
    });
  });

  it('is written once by two workers at the same time (CODE-19)', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-12T07:30');
    await Promise.all([writeDueOverviews(context), writeDueOverviews(context)]);
    expect(await overviews(h)).toEqual([[h.robin, 2]]);
  });

  it('comes at the time its member chose, up to an hour late, and not after that', async () => {
    const { h, context } = await household();
    await choose(h, 'app', { overviewAt: '12:00' });
    expect(await tickedAt(h, context, '2026-10-12T07:30')).toEqual([]);
    expect(await tickedAt(h, context, '2026-10-12T13:00')).toEqual([]);
    expect(await tickedAt(h, context, '2026-10-13T12:59')).toEqual([[h.robin, 2]]);
  });

  it('doesn’t come with nothing to do, in a draft, away, or switched off (CODE-20)', async () => {
    const done = await household();
    await doDay(done.h, '2026-10-15');
    expect(await tickedAt(done.h, done.context, '2026-10-15T07:30')).toEqual([]);

    const draft = await household();
    await draft.h.inIt((tx) => tx.update(plans).set({ status: 'draft', publishedAt: null }));
    expect(await tickedAt(draft.h, draft.context, '2026-10-12T07:30')).toEqual([]);

    const away = await household();
    await away.h.away(week, week);
    expect(await tickedAt(away.h, away.context, '2026-10-12T07:30')).toEqual([]);
    expect(await tickedAt(away.h, away.context, '2026-10-13T07:30')).toHaveLength(1);

    const off = await household(false);
    expect(await tickedAt(off.h, off.context, '2026-10-12T07:30')).toEqual([]);
  });

  it('comes only in the households it is on for (ADR-0015 §3)', async () => {
    for (const on of [true, false]) {
      const { h, context } = await household();
      const flags = onlyFor(on ? h.householdId : 'another');
      const written = await tickedAt(h, { ...context, flags }, '2026-10-12T07:30');
      expect(written).toEqual(on ? [[h.robin, 2]] : []);
    }
  });

  it('comes to nobody for someone without an account (§2)', async () => {
    const { h, context } = await household();
    await h.inIt((tx) => tx.update(members).set({ accountId: null }).where(eq(members.id, h.alex)));
    await giveDay(h, '2026-10-15', h.alex);
    expect(await tickedAt(h, context, '2026-10-15T07:30')).toEqual([]);
  });

  it('comes to a child with an account too, in the app only until a guardian chooses (§3)', async () => {
    const { h, context } = await household();
    const child = await managedTestAccount(db, { guardians: [await accountOf(h, h.robin)] });
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-03-02', accountId: child })
        .where(eq(members.id, h.alex)),
    );
    await giveDay(h, '2026-10-15', h.alex);
    expect(await tickedAt(h, context, '2026-10-15T07:30')).toEqual([[h.alex, 1]]);
  });

  it('is each household’s own, for a member of two', async () => {
    const one = await household();
    const two = await household();
    const account = await accountOf(one.h, one.h.robin);
    await two.h.inIt((tx) =>
      tx.update(members).set({ accountId: account }).where(eq(members.id, two.h.robin)),
    );
    await doDay(two.h, '2026-10-12');
    goTo(two.h, '2026-10-12T07:30');
    expect(await tickedAt(one.h, one.context, '2026-10-12T07:30')).toEqual([[one.h.robin, 2]]);
    expect(await overviews(two.h)).toEqual([]);
    expect(await tickedAt(two.h, two.context, '2026-10-13T07:30')).toEqual([[two.h.robin, 1]]);
  });

  it('counts what nobody has only for someone who lives alone (ADR-0036 §2)', async () => {
    const both = await household();
    await giveDay(both.h, week, null);
    expect(await tickedAt(both.h, both.context, '2026-10-12T07:30')).toEqual([]);

    const { h, context } = await household();
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
    await giveDay(h, week, null);
    expect(await tickedAt(h, context, '2026-10-12T07:30')).toEqual([[h.robin, 2]]);
  });
});

describe('its push (ADR-0014 §3, §4, clarifications)', () => {
  /** The household, with a phone of Robin's that has push on, and what the overview's push says. */
  const pushed = async (channel: Channel, overviewAt = '07:30') => {
    const { h, context } = await household();
    const account = await accountOf(h, h.robin);
    await choose(h, channel, { overviewAt });
    const [session] = await db
      .insert(sessions)
      .values({
        userId: account,
        token: crypto.randomUUID(),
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
    const push = async () => {
      const [row] = await h.inIt((tx) =>
        tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.kind, 'daily.overview'), isNotNull(notifications.pushAfter))),
      );
      if (!row) return null;
      const made = await preparePush(context, { household: h.householdId, notification: row.id });
      return made?.about ?? null;
    };
    return { h, context, account, push };
  };

  it('goes to who chose push, and stays in the list for who didn’t', async () => {
    const chose = await pushed('push');
    await tickedAt(chose.h, chose.context, '2026-10-12T07:30');
    expect(await chose.push()).toEqual({ kind: 'daily.overview', count: 2 });

    const not = await pushed('app');
    expect(await tickedAt(not.h, not.context, '2026-10-12T07:30')).toHaveLength(1);
    expect(await not.push()).toBeNull();
  });

  it('counts again after quiet hours, and doesn’t go once nothing is left', async () => {
    const some = await pushed('push', '07:00');
    await tickedAt(some.h, some.context, '2026-10-12T07:00');
    expect(await some.push()).toBeNull();
    await doDay(some.h, '2026-10-12');
    await some.h.inIt(async (tx) => {
      const [paint] = await tx
        .select({ id: occurrences.id })
        .from(occurrences)
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(eq(tasks.name, 'Paint'));
      if (!paint) throw new Error('No Paint');
      await tx.update(occurrences).set({ status: 'open' }).where(eq(occurrences.id, paint.id));
    });
    goTo(some.h, '2026-10-12T07:30');
    expect(await some.push()).toEqual({ kind: 'daily.overview', count: 1 });

    const none = await pushed('push', '07:00');
    await tickedAt(none.h, none.context, '2026-10-12T07:00');
    expect(await none.push()).toBeNull();
    await doDay(none.h, '2026-10-12');
    goTo(none.h, '2026-10-12T07:30');
    expect(await none.push()).toBeNull();
    // Nor later that day, and it took no place in the day's ceiling.
    await none.h.inIt((tx) => tx.update(occurrences).set({ status: 'open' }));
    expect(await none.push()).toBeNull();
    expect(
      await db.select().from(sentPushes).where(eq(sentPushes.accountId, none.account)),
    ).toEqual([]);
  });

  it('doesn’t go while its member can’t, nor later that day (ADR-0005 §3)', async () => {
    const { h, context, push } = await pushed('push');
    goTo(h, '2026-10-12T07:00');
    // Nobody else can do Robin's tasks, so they stay Robin's.
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: week })).toEqual({
      ok: true,
    });
    expect(await tickedAt(h, context, '2026-10-12T07:30')).toEqual([[h.robin, 2]]);
    expect(await push()).toBeNull();
    goTo(h, '2026-10-12T12:00');
    expect(await endUnavailable(h.head, { member: h.robin })).toMatchObject({ ok: true });
    await writeDueOverviews(context);
    expect(await push()).toBeNull();
    expect(await overviews(h)).toHaveLength(1);
  });

  it('doesn’t go the next day, for a time late in quiet hours', async () => {
    const { h, context, push } = await pushed('push', '22:00');
    expect(await tickedAt(h, context, '2026-10-12T22:00')).toEqual([[h.robin, 2]]);
    expect(await push()).toBeNull();
    goTo(h, '2026-10-13T07:30');
    expect(await push()).toBeNull();
  });

  it('keeps to the ceiling of the day (§4)', async () => {
    const { h, context, account, push } = await pushed('push');
    await tickedAt(h, context, '2026-10-12T07:30');
    const sentAt = new Date(local('2026-10-12T07:30').epochMilliseconds);
    await db
      .insert(sentPushes)
      .values(Array.from({ length: 5 }, () => ({ accountId: account, sentAt })));
    expect(await push()).toBeNull();
  });
});

describe('in the morning e-mail (ADR-0014 §5, clarification)', () => {
  /** The e-mail to Robin that the tick's job makes now, or null. */
  const emailNow = async (h: PlannedHousehold, context: Context): Promise<PreparedEmail | null> => {
    await queueDueEmails({ ...context, queue });
    const jobs = await queue.fetch<Jobs['morning-email']>('morning-email', { batchSize: 100 });
    let made: PreparedEmail | null = null;
    for (const { id, data } of jobs) {
      await queue.complete('morning-email', id);
      if (data.household === h.householdId && data.member === h.robin) {
        // As the worker's job for one household has the flags (ADR-0015 §3).
        const flags = flagsFor(context.flags, data.household);
        made = await prepareMorningEmail({ ...context, flags }, data);
      }
    }
    return made;
  };
  /** Goes to the morning of `day`, with the e-mails of the mornings before it taken. */
  const toMorning = async (h: PlannedHousehold, context: Context, day: string) => {
    goTo(h, '2026-10-09T07:30');
    await emailNow(h, context);
    goTo(h, `${day}T07:30`);
  };

  it('is one line of it, counted then, whatever time was chosen, and once', async () => {
    const { h, context } = await household();
    await choose(h, 'email', { overviewAt: '18:00' });
    await toMorning(h, context, '2026-10-12');
    const email = await emailNow(h, context);
    expect(email?.notifications).toEqual([{ kind: 'daily.overview', count: 2 }]);
    expect(await emailNow(h, context)).toBeNull();
    // Its own in the list, that evening, isn't e-mailed the next morning.
    expect(await tickedAt(h, context, '2026-10-12T18:00')).toHaveLength(1);
    goTo(h, '2026-10-13T07:30');
    expect((await emailNow(h, context))?.notifications).toEqual([
      { kind: 'daily.overview', count: 2 },
    ]);
  });

  it('is there for who chose it, or whom push doesn’t reach, on a day with tasks', async () => {
    for (const [channel, emailFallback, there] of [
      ['app', true, false],
      ['push', false, false],
      ['push', true, true],
      ['push-and-email', false, true],
    ] as const) {
      const { h, context } = await household();
      await choose(h, channel, { emailFallback });
      await toMorning(h, context, '2026-10-12');
      expect(((await emailNow(h, context))?.notifications ?? []).length > 0).toBe(there);
    }
    const free = await household();
    await choose(free.h, 'email');
    await toMorning(free.h, free.context, '2026-10-15');
    await doDay(free.h, '2026-10-15');
    expect(await emailNow(free.h, free.context)).toBeNull();
  });

  it('comes with reminders switched off, and not when it is itself (CODE-20)', async () => {
    for (const on of [true, false]) {
      const { h, context } = await household();
      const flags = settableFlags({ 'daily-overview': on, reminders: !on });
      await choose(h, 'email');
      await toMorning(h, { ...context, flags }, '2026-10-12');
      const email = await emailNow(h, { ...context, flags });
      expect(email?.notifications ?? []).toHaveLength(on ? 1 : 0);
      expect(email?.reminders ?? []).toEqual([]);
    }
  });

  it('is planned only in the households it is on for (ADR-0015 §3)', async () => {
    for (const on of [true, false]) {
      const { h, context } = await household();
      await choose(h, 'email');
      const theirs = { ...context, flags: onlyFor(on ? h.householdId : 'another') };
      await toMorning(h, theirs, '2026-10-12');
      expect((await emailNow(h, theirs))?.notifications ?? []).toHaveLength(on ? 1 : 0);
    }
  });

  it('comes again after an e-mail that failed', async () => {
    const { h, context } = await household();
    await choose(h, 'email');
    await toMorning(h, context, '2026-10-12');
    const email = await emailNow(h, context);
    if (!email) throw new Error('No e-mail');
    await morningEmailFailed(context, { ...email, household: h.householdId, member: h.robin });
    h.clock.advance({ minutes: 30 });
    expect((await emailNow(h, context))?.notifications).toEqual([
      { kind: 'daily.overview', count: 2 },
    ]);
  });

  it('isn’t there while its member can’t, and is the next morning (ADR-0005 §3)', async () => {
    const { h, context } = await household();
    await choose(h, 'email');
    await toMorning(h, context, '2026-10-12');
    // Nobody else can do Robin's tasks, so they stay Robin's.
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: week })).toEqual({
      ok: true,
    });
    expect(await emailNow(h, context)).toBeNull();
    goTo(h, '2026-10-13T07:30');
    expect((await emailNow(h, context))?.notifications).toEqual([
      { kind: 'daily.overview', count: 2 },
    ]);
  });

  it('is there for someone alone, whatever they said before (ADR-0036 §2)', async () => {
    const { h, context } = await household();
    await choose(h, 'email');
    await toMorning(h, context, '2026-10-12');
    // Nobody else can do Robin's tasks, so they stay Robin's.
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: week })).toEqual({
      ok: true,
    });
    await h.inIt((tx) => tx.delete(members).where(eq(members.id, h.alex)));
    expect((await emailNow(h, context))?.notifications).toEqual([
      { kind: 'daily.overview', count: 2 },
    ]);
  });

  it('leaves out what a leave moved that day (ADR-0018 §8)', async () => {
    const { h, context } = await household();
    await choose(h, 'email');
    await h.share(h.alex, 100);
    await giveDay(h, '2026-10-15', h.alex);
    await toMorning(h, context, '2026-10-15');
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    const [dishes] = await h.inIt((tx) =>
      tx
        .select({ member: assignments.memberId, unlistedOn: assignments.unlistedOn })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .where(eq(occurrences.date, '2026-10-15')),
    );
    expect(dishes).toEqual({ member: h.robin, unlistedOn: '2026-10-15' });
    expect(await emailNow(h, context)).toBeNull();
    // Their list, which nobody else sees, has it.
    await writeDueOverviews(context);
    expect(await overviews(h)).toEqual([[h.robin, 1]]);
  });
});
