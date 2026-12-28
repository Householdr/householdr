import { createECDH, randomBytes } from 'node:crypto';
import {
  accountPushes,
  accounts,
  assignments,
  households,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  pushSubscriptions,
  sentPushes,
  sessions,
  tasks,
  unavailabilities,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { endUnavailable, reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { removeMember } from '../households/remove-member';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { removeTask } from '../tasks/remove-task';
import { lockWaits, recordingLogger, settableFlags } from '../testing';
import { prepareAccountPush } from './account-push';
import { householdNotifications } from './household-notifications';
import { preparePush, pushSent } from './push-delivery';
import { queueDueReminders } from './reminders';

// Fixed tasks' reminders, from the tick to their push (ADR-0014 §4, §7, clarifications), on a real
// database (TEST-11). Invented households, endpoints and keys (TEST-8).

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

const at = (text: string) => Temporal.Instant.from(text);
const local = (text: string) => Temporal.PlainDateTime.from(text);
const week = '2026-10-12';
const monday = '2026-10-12';
/** Monday 12 October 2026, 17:00 in Brussels, as cooking's window opens. */
const opens = at('2026-10-12T15:00:00Z');
/** A task at set times every day, on the day itself (ADR-0004 §4). */
const daily = (name: string, fromTime: string, toTime: string) => ({
  name,
  duration: 30,
  frequency: 'daily',
  start: monday,
  onMiss: 'lapse',
  when: 'set',
  fromDay: 0,
  fromTime,
  toDay: 0,
  toTime,
});

/**
 * Ash Lane, where Robin, its head, has everything to do: Alex has a share of 0. Its week of 12
 * October is published, with `given` tasks at set times, cooking from 17:00 to 19:00 unless told
 * otherwise, and dishes any time. Robin is signed in on a phone that has push on.
 */
const household = async (given = [daily('Cook', '17:00', '19:00')], weeks = [week]) => {
  const h = await plannedHousehold(db);
  opened.push(h);
  for (const task of given) {
    const added = await addTask(h.head, task);
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
  }
  await h.task('Dishes', 20, 'daily', monday);
  await h.share(h.alex, 0);
  for (const each of weeks) {
    await draftPlan(h.scheduler, { week: each });
    await publishPlan(h.scheduler, { week: each });
  }
  const [robin] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.robin)),
  );
  if (!robin?.account) throw new Error('No account');
  const account = robin.account;
  const [session] = await db
    .insert(sessions)
    .values({
      userId: account,
      token: crypto.randomUUID(),
      expiresAt: new Date('2026-12-08T08:00:00Z'),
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
  const context = {
    db,
    queue,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
    logger: recordingLogger(),
  };
  return { h, account, context };
};

const goTo = (h: PlannedHousehold, time: Temporal.Instant) => {
  h.clock.advance(h.clock.now().until(time));
};

/** The household's reminders as stored, oldest first: whose, and when each push is due. */
const remindersIn = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        id: notifications.id,
        member: notifications.memberId,
        reminded: notifications.reminded,
        pushAfter: notifications.pushAfter,
        emailAfter: notifications.emailAfter,
      })
      .from(notifications)
      .where(eq(notifications.kind, 'reminder.due'))
      .orderBy(asc(notifications.at)),
  );

const jobFor = async (h: PlannedHousehold) => {
  const latest = (await remindersIn(h)).at(-1);
  if (!latest) throw new Error('No reminder');
  return { household: h.householdId, notification: latest.id };
};

const dueAt = async (h: PlannedHousehold) =>
  (await remindersIn(h)).at(-1)?.pushAfter?.toISOString() ?? null;

/** The assignment of `task` on `day`, as it is now. */
const assignmentOf = async (h: PlannedHousehold, task: string, day: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id, version: assignments.version, occurrence: occurrences.id })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(and(eq(tasks.name, task), eq(occurrences.date, day))),
  );
  if (!row) throw new Error(`No ${task} on ${day}`);
  return row;
};

/**
 * Gives `task` of `day`, carried over into the next week's plan, to `first` in its own week's plan
 * and to `second` in that one.
 */
const carriedOver = async (
  h: PlannedHousehold,
  { task, day, first, second }: { task: string; day: string; first: string; second: string },
) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(and(eq(tasks.name, task), eq(occurrences.date, day)))
      .orderBy(asc(plans.weekStart)),
  );
  expect(rows).toHaveLength(2);
  for (const [index, member] of [first, second].entries()) {
    const id = rows[index]?.id ?? '';
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: member }).where(eq(assignments.id, id)),
    );
  }
};

/** Gives Alex quiet hours of their own. */
const alexsQuietHours = async (h: PlannedHousehold, quietStart: string, quietEnd: string) => {
  const [alex] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, h.alex)),
  );
  if (!alex?.account) throw new Error('No account');
  await db.insert(notificationPreferences).values({
    accountId: alex.account,
    channels: {},
    quietStart,
    quietEnd,
    emailFallback: true,
    version: 1,
  });
};

const whom = async (h: PlannedHousehold) => (await remindersIn(h)).map(({ member }) => member);

/** On Sunday 18 October from 20:00 until `toTime` on Monday, in both weeks' plans. */
const overnight = async (toTime: string) => {
  const task = {
    ...daily('Watch the oven', '20:00', toTime),
    frequency: 'weekly',
    start: '2026-10-18',
    toDay: 1,
  };
  const { h, account, context } = await household([task], [week, '2026-10-19']);
  const carry = (first: string, second: string) =>
    carriedOver(h, { task: task.name, day: task.start, first, second });
  return { h, account, context, carry };
};

const giveAlex = async (h: PlannedHousehold, task: string, day: string) => {
  const { id, version } = await assignmentOf(h, task, day);
  expect(await moveAssignment(h.head, { assignment: id, version, member: h.alex })).toEqual({
    ok: true,
  });
};

/** Robin can't until `until`, with what they have left theirs, as if nobody could take it. */
const cannot = (h: PlannedHousehold, until: Temporal.Instant) =>
  h.inIt((tx) =>
    tx.insert(unavailabilities).values({
      householdId: h.householdId,
      memberId: h.robin,
      startsAt: new Date(h.clock.now().epochMilliseconds),
      endsAt: new Date(until.epochMilliseconds),
    }),
  );

/**
 * Runs `first`, starts `second` before it commits, and commits once `second` waits for it, after
 * `meanwhile`. Returns what comes of `second`, which goes on from there.
 */
const whileWaiting = async <T>(
  first: (db: Database) => Promise<unknown>,
  second: () => Promise<T>,
  meanwhile?: (db: Database) => unknown,
) => {
  const { waiting } = await db.transaction(async (tx) => {
    await first(tx as unknown as Database);
    const waiting = second();
    while ((await lockWaits(db)) < 1) await new Promise((resolve) => setTimeout(resolve, 5));
    await meanwhile?.(tx as unknown as Database);
    return { waiting };
  });
  return waiting;
};

const cookUntil = (day: string) => ({ name: 'Cook', until: local(`${day}T19:00`) });

describe('queueDueReminders (ADR-0014 §4, §7)', () => {
  it('reminds whoever has a fixed task as its window opens and an hour before it closes, once each', async () => {
    const { h, context } = await household();
    goTo(h, opens.subtract({ minutes: 1 }));
    await queueDueReminders(context);
    expect(await remindersIn(h)).toEqual([]);
    goTo(h, opens);
    await queueDueReminders(context);
    await queueDueReminders(context);
    const { occurrence } = await assignmentOf(h, 'Cook', monday);
    const first = {
      id: expect.any(String) as string,
      member: h.robin,
      reminded: [occurrence],
      pushAfter: new Date(opens.epochMilliseconds),
      // Never in a morning e-mail itself (§5).
      emailAfter: null,
    };
    expect(await remindersIn(h)).toEqual([first]);
    const nudge = opens.add({ hours: 1 });
    goTo(h, nudge);
    await queueDueReminders(context);
    await queueDueReminders(context);
    expect(await remindersIn(h)).toEqual([
      first,
      { ...first, pushAfter: new Date(nudge.epochMilliseconds) },
    ]);
  });

  it('names what to do and by when, on the household’s clock, across a clock change', async () => {
    // Clocks go back in Brussels on Sunday 25 October 2026: 17:00 is an hour later in UTC.
    const { h, context } = await household(undefined, [week, '2026-10-19']);
    goTo(h, at('2026-10-25T15:59:00Z'));
    await queueDueReminders(context);
    // Of the days before, whose windows have closed, none comes now.
    expect(await remindersIn(h)).toEqual([]);
    goTo(h, at('2026-10-25T16:00:00Z'));
    await queueDueReminders(context);
    const prepared = await preparePush(context, await jobFor(h));
    const about = { kind: 'reminder.due', tasks: [cookUntil('2026-10-25')] };
    expect(prepared).toMatchObject({ household: 'Ash Lane', about });
    const listed = await householdNotifications({ ...h.head, flags: context.flags });
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.notifications[0]).toMatchObject({ about });
  });

  it('writes and queues one when two workers tick at once (CODE-19)', async () => {
    const { h, context } = await household([
      daily('Cook', '17:00', '19:00'),
      daily('Set the table', '17:03', '18:30'),
    ]);
    goTo(h, opens);
    await Promise.all([queueDueReminders(context), queueDueReminders(context)]);
    const reminders = await remindersIn(h);
    expect(reminders).toHaveLength(1);
    // Due within 5 minutes of each other, so together.
    expect(reminders[0]?.reminded).toHaveLength(2);
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(waiting.filter(({ data }) => data.household === h.householdId)).toHaveLength(1);
  });

  it('decides again under the lock, for whoever has it by then (CODE-19)', async () => {
    const { h, context } = await household();
    await giveAlex(h, 'Cook', monday);
    goTo(h, opens);
    // The time is read again once the lock is taken.
    const written = opens.add({ minutes: 2 });
    // Alex is removed, and their task goes to Robin, while the tick waits to write their reminder.
    await whileWaiting(
      async (tx) => {
        const removing = { ...h.head, db: tx, recentSignIn: true };
        expect(await removeMember(removing, { member: h.alex })).toEqual({ ok: true });
      },
      () => queueDueReminders(context),
      () => {
        h.clock.advance({ minutes: 2 });
      },
    );
    expect(context.logger.lines).toEqual([]);
    expect(await whom(h)).toEqual([h.robin]);
    expect(await dueAt(h)).toBe(written.toString({ fractionalSecondDigits: 3 }));
  });

  it('goes on to the others after an error in one household, logs it, and fails at the end (CODE-3)', async () => {
    const [one, two, three] = [await household(), await household(), await household()];
    const zone = (h: PlannedHousehold, timeZone: string) =>
      h.inIt((tx) => tx.update(households).set({ timeZone }));
    // Whichever comes first, one that fails comes before another.
    for (const { h } of [one, two]) await zone(h, 'No/Such_Zone');
    goTo(three.h, opens);
    await expect(queueDueReminders(three.context)).rejects.toThrow(
      /^reminders\.failed: 2 of \d+ households$/,
    );
    for (const { h } of [one, two]) await zone(h, 'Europe/Brussels');
    expect(await remindersIn(three.h)).toHaveLength(1);
    const { lines } = three.context.logger;
    expect(lines.map(({ level, event }) => [level, event])).toEqual([
      ['error', 'reminders.failed'],
      ['error', 'reminders.failed'],
    ]);
    expect(new Set(lines.map(({ fields }) => fields.household))).toEqual(
      new Set([one.h.householdId, two.h.householdId]),
    );
  });

  describe('for a task that changes hands in their quiet hours (ADR-0014 §2, clarification)', () => {
    /**
     * Sunday 22:00: Alex, whose quiet hours begin at 23:00, has Monday's bins, from 05:00 to 08:45.
     * Robin's began at 21:30, so they would have been reminded at 21:29.
     */
    const handedOver = async () => {
      const { h, context } = await household([daily('Bins', '05:00', '08:45')]);
      await giveAlex(h, 'Bins', monday);
      await alexsQuietHours(h, '23:00', '07:00');
      goTo(h, at('2026-10-11T20:00:00Z'));
      await queueDueReminders(context);
      expect(await remindersIn(h)).toEqual([]);
      return { h, context };
    };

    it('reminds of it only at a time still to come when it does so without notice', async () => {
      const { h, context } = await handedOver();
      expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
      await queueDueReminders(context);
      goTo(h, at('2026-10-12T05:44:00Z'));
      await queueDueReminders(context);
      expect(await remindersIn(h)).toEqual([]);
      // An hour before it closes, as for any task.
      goTo(h, at('2026-10-12T05:45:00Z'));
      await queueDueReminders(context);
      const { occurrence } = await assignmentOf(h, 'Bins', monday);
      expect((await remindersIn(h)).map(({ member, reminded }) => ({ member, reminded }))).toEqual([
        { member: h.robin, reminded: [occurrence] },
      ]);
    });

    it('reminds whoever is told of it at once', async () => {
      const { h, context } = await handedOver();
      const removing = { ...h.head, recentSignIn: true };
      expect(await removeMember(removing, { member: h.alex })).toEqual({ ok: true });
      await queueDueReminders(context);
      expect((await remindersIn(h)).map(({ member }) => member)).toEqual([h.robin]);
    });
  });

  describe('for a task carried over into the next week’s plan (ADR-0002 §2, ADR-0006 §4)', () => {
    /** Sunday 20:00, and Monday 11:00, an hour before it closes at 12:00. */
    const sunday = at('2026-10-18T18:00:00Z');
    const mondayAfter = at('2026-10-19T09:00:00Z');

    it('reminds whoever has it in the plan of the week it is', async () => {
      const { h, context, carry } = await overnight('12:00');
      await carry(h.robin, h.alex);
      goTo(h, sunday);
      await queueDueReminders(context);
      expect(await whom(h)).toEqual([h.robin]);
      goTo(h, mondayAfter);
      await queueDueReminders(context);
      expect(await whom(h)).toEqual([h.robin, h.alex]);
    });

    it('sends no push to who had it once it is someone else’s', async () => {
      const { h, context, carry } = await overnight('12:00');
      await carry(h.robin, h.alex);
      goTo(h, sunday);
      await queueDueReminders(context);
      const job = await jobFor(h);
      await cannot(h, at('2026-10-18T22:00:00Z'));
      expect(await preparePush(context, job)).toBeNull();
      // Robin can again on Monday, when it is Alex's.
      goTo(h, mondayAfter);
      expect(await preparePush(context, job)).toBeNull();
      expect(await dueAt(h)).toBeNull();
    });

    it('sends a push to whoever has it as its window opens', async () => {
      const { h, context, carry } = await overnight('12:00');
      await carry(h.robin, h.alex);
      goTo(h, sunday);
      await queueDueReminders(context);
      expect(await preparePush(context, await jobFor(h))).not.toBeNull();
    });

    it('sends a push to whoever has it from the next week on', async () => {
      const { h, context, carry } = await overnight('12:00');
      await carry(h.alex, h.robin);
      goTo(h, mondayAfter);
      await queueDueReminders(context);
      expect(await whom(h)).toEqual([h.robin]);
      expect(await preparePush(context, await jobFor(h))).not.toBeNull();
    });

    it('still reminds early of what changed hands for next week only', async () => {
      // An hour before it closes at 06:00 is in Robin's quiet hours, so it comes at 21:29.
      const { h, context, carry } = await overnight('06:00');
      await carry(h.robin, h.alex);
      goTo(h, sunday);
      await queueDueReminders(context);
      goTo(h, at('2026-10-18T19:29:00Z'));
      expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
      await queueDueReminders(context);
      // It was Robin's this week all along.
      expect(await whom(h)).toEqual([h.robin, h.robin]);
    });

    it('settles an early reminder of what changed hands for this week', async () => {
      const { h, context, carry } = await overnight('06:00');
      await alexsQuietHours(h, '23:00', '04:00');
      await carry(h.alex, h.alex);
      goTo(h, sunday);
      await queueDueReminders(context);
      // Monday 00:30: it becomes Robin's, in the plan of the week that has begun.
      goTo(h, at('2026-10-18T22:30:00Z'));
      expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
      await queueDueReminders(context);
      expect(await whom(h)).toEqual([h.alex]);
    });
  });

  it('sends a push to go just before quiet hours at once, before they begin', async () => {
    // Opening at 05:00 on Monday, in next week's plan, so due at 21:29 on Sunday.
    const { h, context } = await household([daily('Bins', '05:00', '05:45')]);
    goTo(h, at('2026-10-11T19:29:00Z'));
    await queueDueReminders(context);
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    const job = await jobFor(h);
    expect(waiting.map(({ data }) => data)).toContainEqual(job);
    expect(await preparePush(context, job)).toMatchObject({
      about: { tasks: [{ name: 'Bins', until: local('2026-10-12T05:45') }] },
    });
  });

  it('sends it just into quiet hours after a failed try, or if the tick was late (clarification)', async () => {
    const { h, account, context } = await household([daily('Bins', '05:00', '09:00')]);
    goTo(h, at('2026-10-11T19:29:50Z'));
    await queueDueReminders(context);
    const job = await jobFor(h);
    const push = await preparePush(context, job);
    if (!push) throw new Error('No push');
    await pushSent(context, {
      ...job,
      account,
      place: push.place,
      outcomes: push.targets.map(({ endpoint }) => ({ endpoint, outcome: 'failed' })),
    });
    // 21:34:50, in quiet hours since 21:30.
    goTo(h, at('2026-10-11T19:34:50Z'));
    expect(await preparePush(context, job)).toMatchObject({ about: { tasks: [{ name: 'Bins' }] } });
    const late = await household([daily('Bins', '05:00', '09:00')]);
    goTo(late.h, at('2026-10-11T19:30:20Z'));
    await queueDueReminders(late.context);
    goTo(late.h, at('2026-10-11T19:39:59Z'));
    expect(await preparePush(late.context, await jobFor(late.h))).not.toBeNull();
  });

  it('holds it from 10 minutes into quiet hours, or if its member could again only in them (clarification)', async () => {
    const late = await household([daily('Bins', '05:00', '09:00')]);
    goTo(late.h, at('2026-10-11T19:29:00Z'));
    await queueDueReminders(late.context);
    goTo(late.h, at('2026-10-11T19:40:00Z'));
    expect(await preparePush(late.context, await jobFor(late.h))).toBeNull();
    expect(await dueAt(late.h)).toBe('2026-10-12T05:30:00.000Z');
    const { h, context } = await household([daily('Bins', '05:00', '09:00')]);
    goTo(h, at('2026-10-11T19:00:00Z'));
    await cannot(h, at('2026-10-11T22:00:00Z'));
    goTo(h, at('2026-10-11T19:29:00Z'));
    await queueDueReminders(context);
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    goTo(h, at('2026-10-11T19:33:00Z'));
    expect(await endUnavailable(h.head, { member: h.robin })).toMatchObject({ ok: true });
    expect(await dueAt(h)).toBe('2026-10-11T19:33:00.000Z');
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    expect(await dueAt(h)).toBe('2026-10-12T05:30:00.000Z');
  });

  it('comes to nobody for a task done, or while the household is away (ADR-0005 §5)', async () => {
    const done = await household();
    goTo(done.h, at('2026-10-12T13:00:00Z'));
    const { occurrence } = await assignmentOf(done.h, 'Cook', monday);
    expect(await completeOccurrence(done.h.head, { occurrence })).toMatchObject({ ok: true });
    goTo(done.h, opens);
    await queueDueReminders(done.context);
    expect(await remindersIn(done.h)).toEqual([]);
    const away = await household();
    await away.h.away(monday, monday);
    goTo(away.h, opens);
    await queueDueReminders(away.context);
    expect(await remindersIn(away.h)).toEqual([]);
  });

  it('comes for no task without set times, nor from a plan still a draft', async () => {
    const { h, context } = await household([]);
    goTo(h, opens);
    await queueDueReminders(context);
    expect(await remindersIn(h)).toEqual([]);
    const drafted = await household([daily('Cook', '17:00', '19:00')], []);
    await draftPlan(drafted.h.scheduler, { week });
    goTo(drafted.h, opens);
    await queueDueReminders(drafted.context);
    expect(await remindersIn(drafted.h)).toEqual([]);
  });

  it('writes none while reminders are switched off, and shows and sends none written before (ADR-0015 §4)', async () => {
    const { h, context } = await household();
    const off = { ...context, flags: settableFlags({ reminders: false }) };
    goTo(h, opens);
    await queueDueReminders(off);
    expect(await remindersIn(h)).toEqual([]);
    await queueDueReminders(context);
    const listed = await householdNotifications({ ...h.head, flags: off.flags });
    expect(listed.ok && listed.notifications.map(({ about }) => about.kind)).not.toContain(
      'reminder.due',
    );
    // Turned off while its push was queued.
    expect(await preparePush(off, await jobFor(h))).toBeNull();
    expect(await dueAt(h)).toBeNull();
  });

  it('keeps one in the list, with no push queued, on an instance without push', async () => {
    const { h, context } = await household();
    goTo(h, opens);
    await queueDueReminders({ ...context, pushOffered: false });
    expect(await remindersIn(h)).toHaveLength(1);
    const waiting = await queue.fetch<Jobs['notification-push']>('notification-push', {
      batchSize: 100,
    });
    expect(waiting.filter(({ data }) => data.household === h.householdId)).toEqual([]);
  });
});

describe('preparePush for a reminder (ADR-0014 §4, clarification)', () => {
  it('names only the tasks still to do and still theirs, and drops one with none left', async () => {
    const { h, context } = await household([
      daily('Cook', '17:00', '19:00'),
      daily('Set the table', '17:00', '18:30'),
    ]);
    goTo(h, opens);
    await queueDueReminders(context);
    const { occurrence } = await assignmentOf(h, 'Set the table', monday);
    expect(await completeOccurrence(h.head, { occurrence })).toMatchObject({ ok: true });
    expect(await preparePush(context, await jobFor(h))).toMatchObject({
      about: { kind: 'reminder.due', tasks: [cookUntil(monday)] },
    });
    // The next one's task goes to Alex between its notification and its push.
    goTo(h, opens.add({ hours: 1 }));
    await queueDueReminders(context);
    await giveAlex(h, 'Cook', monday);
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    expect(await dueAt(h)).toBeNull();
    // Decided already, so none comes to Alex.
    await queueDueReminders(context);
    expect((await remindersIn(h)).map(({ member }) => member)).toEqual([h.robin, h.robin]);
  });

  it('waits while its member can’t, and goes at once when they can after all', async () => {
    const { h, context } = await household();
    goTo(h, opens.subtract({ hours: 1 }));
    await cannot(h, at('2026-10-12T16:30:00Z'));
    goTo(h, opens);
    await queueDueReminders(context);
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    expect(await dueAt(h)).toBe('2026-10-12T16:30:00.000Z');
    goTo(h, opens.add({ minutes: 20 }));
    expect(await endUnavailable(h.head, { member: h.robin })).toMatchObject({ ok: true });
    expect(await dueAt(h)).toBe('2026-10-12T15:20:00.000Z');
    expect(await preparePush(context, await jobFor(h))).toMatchObject({
      about: { tasks: [cookUntil(monday)] },
    });
  });

  it('goes at once too when they can again just as its push is decided', async () => {
    const { h, context } = await household();
    await cannot(h, at('2026-10-12T16:30:00Z'));
    goTo(h, opens);
    await queueDueReminders(context);
    const job = await jobFor(h);
    const ended = await whileWaiting(
      async (tx) => {
        expect(await preparePush({ ...context, db: tx }, job)).toBeNull();
      },
      () => endUnavailable(h.head, { member: h.robin }),
    );
    expect(ended).toMatchObject({ ok: true });
    expect(await dueAt(h)).toBe('2026-10-12T15:00:00.000Z');
  });

  it('is decided again when the end of their “I can’t today” moves', async () => {
    const { h, context } = await household();
    await cannot(h, at('2026-10-14T22:00:00Z'));
    goTo(h, opens);
    await queueDueReminders(context);
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    // Past their quiet hours of that night too.
    expect(await dueAt(h)).toBe('2026-10-15T05:30:00.000Z');
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: monday })).toEqual({
      ok: true,
    });
    expect(await dueAt(h)).toBe('2026-10-12T15:00:00.000Z');
  });

  it('isn’t sent to a member who chose the app only, read as it is sent', async () => {
    const { h, account, context } = await household();
    goTo(h, opens);
    await queueDueReminders(context);
    await db.insert(notificationPreferences).values({
      accountId: account,
      channels: { reminders: 'app' },
      quietStart: '21:30',
      quietEnd: '07:30',
      emailFallback: true,
      version: 1,
    });
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    expect(await dueAt(h)).toBeNull();
  });

  it('says so in the list once its task is removed, and is never sent', async () => {
    const { h, context } = await household();
    goTo(h, opens);
    await queueDueReminders(context);
    const [cook] = await h.inIt((tx) =>
      tx
        .select({ taskId: tasks.id, version: tasks.version })
        .from(tasks)
        .where(eq(tasks.name, 'Cook')),
    );
    expect(await removeTask(h.head, cook)).toEqual({ ok: true });
    expect(await preparePush(context, await jobFor(h))).toBeNull();
    const listed = await householdNotifications({ ...h.head, flags: context.flags });
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.notifications[0]?.about).toEqual({ kind: 'reminder.due', tasks: [] });
  });
});

describe('the daily ceiling’s room for reminders (ADR-0014 §4, clarification)', () => {
  /** Robin's notification that the week was published, its push due now. */
  const published = async (h: PlannedHousehold) => {
    const [row] = await h.inIt((tx) =>
      tx
        .update(notifications)
        .set({
          at: new Date(h.clock.now().epochMilliseconds),
          pushCounted: false,
          pushAfter: new Date(h.clock.now().epochMilliseconds),
        })
        .where(and(eq(notifications.kind, 'plan.published'), eq(notifications.memberId, h.robin)))
        .returning({ id: notifications.id }),
    );
    if (!row) throw new Error('No notification');
    return { household: h.householdId, notification: row.id };
  };
  const sent = (account: string, h: PlannedHousehold, count: number) =>
    db.insert(sentPushes).values(
      Array.from({ length: count }, () => ({
        accountId: account,
        sentAt: new Date(h.clock.now().epochMilliseconds),
      })),
    );

  it('leaves it when a guardian is told of a child too, whose push comes from no household (§2)', async () => {
    const pushed = async (before: number) => {
      const { h, account, context } = await household();
      goTo(h, at('2026-10-12T08:00:00Z'));
      await sent(account, h, before);
      const now = new Date(h.clock.now().epochMilliseconds);
      const [row] = await db
        .insert(accountPushes)
        .values({ kind: 'child-removed', accountId: account, at: now, pushAfter: now })
        .returning({ id: accountPushes.id });
      if (!row) throw new Error('No push');
      return (await prepareAccountPush(context, row)) !== null;
    };
    expect([await pushed(2), await pushed(3)]).toEqual([true, false]);
  });

  it('leaves it for the day’s reminders still to come, which then go', async () => {
    const { h, account, context } = await household();
    goTo(h, at('2026-10-12T08:00:00Z'));
    // Of 5 a day, 3 went and cooking's 2 reminders are to come.
    await sent(account, h, 3);
    expect(await preparePush(context, await published(h))).toBeNull();
    goTo(h, opens);
    await queueDueReminders(context);
    expect(await preparePush(context, await jobFor(h))).not.toBeNull();
    goTo(h, opens.add({ hours: 1 }));
    await queueDueReminders(context);
    expect(await preparePush(context, await jobFor(h))).not.toBeNull();
  });

  it('counts a reminder notified whose push hasn’t gone, and no more than there are', async () => {
    const { h, account, context } = await household();
    goTo(h, opens);
    await queueDueReminders(context);
    await sent(account, h, 2);
    expect(await preparePush(context, await published(h))).not.toBeNull();
    // 3 went, and one is to go now and one at 18:00.
    expect(await preparePush(context, await published(h))).toBeNull();
  });

  it('counts one the tick notifies between its reads of those to come and those notified', async () => {
    const { h, account, context } = await household();
    goTo(h, opens);
    await sent(account, h, 3);
    const job = await published(h);
    // The push has read nothing of the plans yet, and goes on once the tick has committed.
    const push = await whileWaiting(
      (tx) => tx.execute(sql`lock table ${plans} in access exclusive mode`),
      () => preparePush(context, job),
      (tx) => queueDueReminders({ ...context, db: tx }),
    );
    // 3 went, the first reminder is to go now and the second at 18:00.
    expect(push).toBeNull();
    expect(await remindersIn(h)).toHaveLength(1);
  });

  it('counts one carried over for whoever has it this week (ADR-0002 §2)', async () => {
    // Monday 10:00, with its reminder of 11:00 to come and 4 pushes gone.
    const beforeIt = at('2026-10-19T08:00:00Z');
    for (const isRobins of [true, false]) {
      const { h, account, context, carry } = await overnight('12:00');
      await carry(isRobins ? h.alex : h.robin, isRobins ? h.robin : h.alex);
      goTo(h, beforeIt);
      await sent(account, h, 4);
      const push = await preparePush(context, await published(h));
      expect(push === null).toBe(isRobins);
    }
  });

  it('counts those from the account’s other households', async () => {
    const { h, account, context } = await household([]);
    const birch = await household();
    // Robin of Ash Lane has the tasks of Birch Court too.
    await birch.h.inIt((tx) =>
      tx.update(members).set({ accountId: account }).where(eq(members.id, birch.h.robin)),
    );
    await db.delete(accounts).where(eq(accounts.id, birch.account));
    goTo(h, at('2026-10-12T08:00:00Z'));
    await sent(account, h, 3);
    expect(await preparePush(context, await published(h))).toBeNull();
  });

  it('leaves none for an account whose reminders aren’t pushed', async () => {
    const { h, account, context } = await household();
    goTo(h, at('2026-10-12T08:00:00Z'));
    await sent(account, h, 3);
    await db.insert(notificationPreferences).values({
      accountId: account,
      channels: { reminders: 'email' },
      quietStart: '21:30',
      quietEnd: '07:30',
      emailFallback: true,
      version: 1,
    });
    expect(await preparePush(context, await published(h))).not.toBeNull();
  });

  it('leaves none while reminders are switched off (ADR-0015 §4)', async () => {
    const { h, account, context } = await household();
    goTo(h, at('2026-10-12T08:00:00Z'));
    await sent(account, h, 3);
    const off = { ...context, flags: settableFlags({ reminders: false }) };
    expect(await preparePush(off, await published(h))).not.toBeNull();
  });
});
