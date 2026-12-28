import { createECDH, randomBytes } from 'node:crypto';
import {
  assignments,
  households,
  inHousehold,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  profileGuardians,
  pushSubscriptions,
  sentPushes,
  sessions,
  suspensions,
  tasks,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { endUnavailable, reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { managedTestAccount, recordingLogger, settableFlags } from '../testing';
import { householdNotifications } from './household-notifications';
import { morningEmailFailed, prepareMorningEmail, queueDueEmails } from './morning-email';
import { preparePush } from './push-delivery';
import { queueDueReminders } from './reminders';
import { prepareSameDayEmail } from './same-day-email';

// The reminders of a fixed task whose member has no account, which go to their guardians in the
// household, or else to its heads (ADR-0014 §2, clarification), on a real database (TEST-11).
// Invented households, endpoints and keys (TEST-8). Times are Brussels', two hours ahead of UTC.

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
let opened: PlannedHousehold[] = [];
const ashLane = async () => {
  const h = await plannedHousehold(db);
  opened.push(h);
  return h;
};
// Closed after it: the jobs visit every open household, so each later test would wait for them all.
afterEach(async () => {
  for (const h of opened) {
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
  }
  opened = [];
});

const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const week = '2026-10-12';
const fixed = (name: string, fromTime: string, toTime: string, toDay = 0) => ({
  name,
  duration: 30,
  frequency: toDay > 0 ? 'weekly' : 'daily',
  start: week,
  onMiss: 'lapse',
  when: 'set',
  fromDay: 0,
  fromTime,
  toDay,
  toTime,
});
const bins = fixed('Bins', '17:00', '19:00');
/** From Monday 18:00 to Wednesday 12:00. */
const paint = fixed('Paint', '18:00', '12:00', 2);

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

/** Turns push on for `account`, on a phone of its own. */
const withPush = async (account: string) => {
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
};

/** Makes `account` a guardian of `child`, a profile of the household. */
const guard = (h: PlannedHousehold, child: string, account: string) =>
  h.inIt((tx) =>
    tx
      .insert(profileGuardians)
      .values({ householdId: h.householdId, memberId: child, accountId: account }),
  );

/** Gives every occurrence of `task` to `member`, telling nobody. */
const give = (h: PlannedHousehold, task: string, member: string) =>
  h.inIt((tx) =>
    tx
      .update(assignments)
      .set({ memberId: member })
      .where(
        inArray(
          assignments.occurrenceId,
          tx
            .select({ id: occurrences.id })
            .from(occurrences)
            .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
            .where(eq(tasks.name, task)),
        ),
      ),
  );

/**
 * Ash Lane, with Robin, its head, Alex, an adult, and Sam, a child without an account, whose
 * guardians are `guardians`. The week of 12 October is published, with `given` all Sam's. Everyone's
 * phone has push on unless `push` is off.
 */
const household = async (
  guardians: ('robin' | 'alex')[],
  {
    given = [bins],
    push = true,
    role = 'child',
    weeks = [week],
  }: {
    given?: (typeof bins)[];
    push?: boolean;
    role?: 'adult' | 'child';
    weeks?: string[];
  } = {},
) => {
  const h = await ashLane();
  for (const task of given) {
    const added = await addTask(h.head, task);
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
  }
  const birthDate = role === 'child' ? '2018-03-01' : null;
  const [sam] = await h.inIt((tx) =>
    tx
      .insert(members)
      .values({ householdId: h.householdId, name: 'Sam', role, birthDate })
      .returning({ id: members.id }),
  );
  if (!sam) throw new Error('No Sam');
  for (const guardian of guardians) await guard(h, sam.id, await accountOf(h, h[guardian]));
  for (const each of weeks) {
    await draftPlan(h.scheduler, { week: each });
    await publishPlan(h.scheduler, { week: each });
  }
  for (const { name } of given) await give(h, name, sam.id);
  if (push) for (const member of [h.robin, h.alex]) await withPush(await accountOf(h, member));
  const context = {
    db,
    queue,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
    logger: recordingLogger(),
  };
  return { h: { ...h, sam: sam.id }, context };
};
type Household = Awaited<ReturnType<typeof household>>['h'];

const goTo = (h: PlannedHousehold, time: string) => {
  h.clock.advance(h.clock.now().until(local(time)));
};

/** The household's reminders as stored, oldest first: to whom, and of whose tasks. */
const remindersIn = (h: PlannedHousehold) =>
  h.inIt((tx) =>
    tx
      .select({
        id: notifications.id,
        to: notifications.memberId,
        of: notifications.subjectId,
        pushAfter: notifications.pushAfter,
      })
      .from(notifications)
      .where(eq(notifications.kind, 'reminder.due'))
      .orderBy(asc(notifications.at), asc(notifications.memberId)),
  );
const whom = async (h: PlannedHousehold) =>
  (await remindersIn(h)).map(({ to, of }) => ({ to, of }));

/** The push of the reminder to `member`, as it is decided now. */
const pushTo = async (
  h: PlannedHousehold,
  context: Parameters<typeof preparePush>[0],
  member: string,
) => {
  const reminder = (await remindersIn(h)).findLast(({ to }) => to === member);
  if (!reminder) throw new Error('No reminder');
  return preparePush(context, { household: h.householdId, notification: reminder.id });
};

const on = async (h: PlannedHousehold, day: string, task = 'Bins') => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({
        occurrence: occurrences.id,
        assignment: assignments.id,
        version: assignments.version,
      })
      .from(occurrences)
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .innerJoin(assignments, eq(assignments.occurrenceId, occurrences.id))
      .where(and(eq(tasks.name, task), eq(occurrences.date, day))),
  );
  if (!row) throw new Error(`No ${task}`);
  return row;
};

const samsBins = (day: string) => ({
  kind: 'reminder.due',
  member: 'Sam',
  tasks: [{ name: 'Bins', until: Temporal.PlainDateTime.from(`${day}T19:00`) }],
});

describe('a reminder of a task of someone without an account (ADR-0014 §2, clarification)', () => {
  it('goes to their guardian there, not to a head, saying whose it is, and again an hour before', async () => {
    const { h, context } = await household(['alex']);
    goTo(h, `${week}T16:59`);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([]);
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    await queueDueReminders(context);
    const sams = { to: h.alex, of: h.sam };
    expect(await whom(h)).toEqual([sams]);
    expect(await pushTo(h, context, h.alex)).toMatchObject({ about: samsBins(week) });
    const listed = await householdNotifications({ ...h.adult, flags: context.flags });
    expect(listed).toMatchObject({ ok: true });
    expect(listed.ok && listed.notifications.map(({ about }) => about)).toContainEqual(
      samsBins(week),
    );
    goTo(h, `${week}T18:00`);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([sams, sams]);
  });

  it('comes to the child instead once they have an account, also a managed one', async () => {
    const { h, context } = await household(['alex']);
    const accountId = await managedTestAccount(db, { guardians: [await accountOf(h, h.alex)] });
    await h.inIt((tx) => tx.update(members).set({ accountId }).where(eq(members.id, h.sam)));
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([{ to: h.sam, of: null }]);
  });

  it('doesn’t come once the task is done, nor its push', async () => {
    const { h, context } = await household(['alex']);
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    const { occurrence } = await on(h, week);
    expect(await completeOccurrence(h.head, { occurrence, doers: [h.sam] })).toMatchObject({
      ok: true,
    });
    expect(await pushTo(h, context, h.alex)).toBeNull();
    goTo(h, `${week}T18:00`);
    await queueDueReminders(context);
    expect(await whom(h)).toHaveLength(1);
  });

  it('goes to each of two guardians once', async () => {
    const { h, context } = await household(['robin', 'alex']);
    goTo(h, `${week}T17:00`);
    await Promise.all([queueDueReminders(context), queueDueReminders(context)]);
    expect(new Set((await whom(h)).map(({ to }) => to))).toEqual(new Set([h.robin, h.alex]));
    expect(await whom(h)).toHaveLength(2);
    for (const member of [h.robin, h.alex]) {
      expect(await pushTo(h, context, member)).toMatchObject({ about: samsBins(week) });
    }
  });

  it('goes to the heads if they have no guardian there, as an adult without an account has none', async () => {
    for (const role of ['child', 'adult'] as const) {
      const { h, context } = await household([], { role });
      goTo(h, `${week}T17:00`);
      await queueDueReminders(context);
      expect(await whom(h)).toEqual([{ to: h.robin, of: h.sam }]);
    }
  });

  it('goes to no guardian who lives in another household, or left this one', async () => {
    const { h, context } = await household(['alex']);
    const elsewhere = await ashLane();
    await guard(h, h.sam, await accountOf(elsewhere, elsewhere.robin));
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toMatchObject({
      ok: true,
    });
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([{ to: h.robin, of: h.sam }]);
    expect(await whom(elsewhere)).toEqual([]);
  });

  it('isn’t pushed to someone who stopped being their guardian meanwhile', async () => {
    const { h, context } = await household(['robin', 'alex']);
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    const alex = await accountOf(h, h.alex);
    await h.inIt((tx) => tx.delete(profileGuardians).where(eq(profileGuardians.accountId, alex)));
    expect(await pushTo(h, context, h.alex)).toBeNull();
    expect(await pushTo(h, context, h.robin)).not.toBeNull();
  });

  it('isn’t pushed once a head gave the task to someone else, or the household is away', async () => {
    const { h, context } = await household(['alex']);
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    const { assignment, version } = await on(h, week);
    expect(await moveAssignment(h.head, { assignment, version, member: h.robin })).toEqual({
      ok: true,
    });
    expect(await pushTo(h, context, h.alex)).toBeNull();
    await h.away('2026-10-13', '2026-10-13');
    goTo(h, '2026-10-13T17:00');
    await queueDueReminders(context);
    expect(await whom(h)).toHaveLength(1);
  });

  it('sends nothing to a suspended guardian, nor tells a head instead', async () => {
    const { h, context } = await household(['alex']);
    await db.insert(suspensions).values({
      accountId: await accountOf(h, h.alex),
      reason: 'taken-over',
      caseNumber: '1',
      suspendedAt: new Date(h.clock.now().epochMilliseconds),
    });
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    expect(await pushTo(h, context, h.alex)).toBeNull();
    expect((await whom(h)).map(({ to }) => to)).toEqual([h.alex]);
  });

  it('waits while the guardian can’t, or whoever has the task, until they can', async () => {
    const { h, context } = await household(['alex']);
    goTo(h, `${week}T16:00`);
    // Said for the guardian, then for Sam, with the bins left Sam's, as if nobody could take them.
    for (const [as, member, time] of [
      [h.adult, h.alex, '17:00'],
      [h.head, h.sam, '18:00'],
    ] as const) {
      expect(await reportUnavailable(as, { member, lastDay: week })).toEqual({ ok: true });
      await give(h, 'Bins', h.sam);
      goTo(h, `${week}T${time}`);
      await queueDueReminders(context);
      expect(await pushTo(h, context, h.alex)).toBeNull();
      expect((await remindersIn(h)).at(-1)?.pushAfter).toEqual(
        new Date(local('2026-10-13T07:30').epochMilliseconds),
      );
      expect(await endUnavailable(as, { member })).toMatchObject({ ok: true });
      expect(await pushTo(h, context, h.alex)).toMatchObject({ about: samsBins(week) });
    }
  });

  it('comes to each before their own quiet hours, once', async () => {
    const { h, context } = await household(['robin', 'alex'], {
      given: [fixed('Bins', '06:00', '06:30')],
    });
    await db.insert(notificationPreferences).values({
      accountId: await accountOf(h, h.alex),
      channels: {},
      emailFallback: false,
      version: 1,
      quietStart: '20:00',
      quietEnd: '07:00',
    });
    // Tuesday's bins, on Monday evening.
    const alexs = { to: h.alex, of: h.sam };
    goTo(h, `${week}T19:58`);
    await queueDueReminders(context);
    const before = await whom(h);
    expect(before).toEqual([]);
    goTo(h, `${week}T19:59`);
    await queueDueReminders(context);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([alexs]);
    goTo(h, `${week}T21:28`);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([alexs]);
    goTo(h, `${week}T21:29`);
    await queueDueReminders(context);
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([alexs, { to: h.robin, of: h.sam }]);
    // Whom it went to is kept only until all had theirs (ADR-0012 §2).
    const kept = await h.inIt((tx) =>
      tx.select({ settledFor: occurrences.settledFor }).from(occurrences),
    );
    expect(kept.filter(({ settledFor }) => Object.keys(settledFor).length > 0)).toEqual([]);
  });

  it('comes apart from the reader’s own reminder of a task at the same time', async () => {
    const { h, context } = await household(['alex'], {
      given: [bins, fixed('Cook', '17:00', '19:00')],
    });
    await give(h, 'Cook', h.alex);
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    const reminders = await whom(h);
    expect(reminders).toHaveLength(2);
    expect(reminders).toContainEqual({ to: h.alex, of: null });
    expect(reminders).toContainEqual({ to: h.alex, of: h.sam });
    const listed = await householdNotifications({ ...h.adult, flags: context.flags });
    if (!listed.ok) throw new Error(listed.error);
    const abouts = listed.notifications.map(({ about }) => about);
    expect(abouts).toContainEqual(samsBins(week));
    expect(abouts).toContainEqual({
      kind: 'reminder.due',
      tasks: [{ name: 'Cook', until: Temporal.PlainDateTime.from(`${week}T19:00`) }],
    });
  });

  it('comes on the household’s clock after clocks go back', async () => {
    // On Sunday 25 October 2026, 17:00 in Brussels is 16:00 in UTC, an hour later than before.
    const { h, context } = await household(['alex'], { weeks: [week, '2026-10-19'] });
    h.clock.advance(h.clock.now().until('2026-10-25T15:59:00Z'));
    await queueDueReminders(context);
    expect(await whom(h)).toEqual([]);
    h.clock.advance({ minutes: 1 });
    await queueDueReminders(context);
    expect(await pushTo(h, context, h.alex)).toMatchObject({ about: samsBins('2026-10-25') });
  });

  it('has its room in the guardian’s day, before other pushes (§4, clarification)', async () => {
    const { h, context } = await household(['alex']);
    goTo(h, `${week}T10:00`);
    const accountId = await accountOf(h, h.alex);
    const sentAt = new Date(h.clock.now().epochMilliseconds);
    await db.insert(sentPushes).values(Array.from({ length: 3 }, () => ({ accountId, sentAt })));
    // Of the 2 left, both are for the bins, at 17:00 and 18:00.
    const [published] = await h.inIt((tx) =>
      tx
        .insert(notifications)
        .values({
          householdId: h.householdId,
          memberId: h.alex,
          kind: 'plan.published',
          week,
          at: sentAt,
          pushAfter: sentAt,
        })
        .returning({ id: notifications.id }),
    );
    const job = { household: h.householdId, notification: published?.id ?? '' };
    expect(await preparePush(context, job)).toBeNull();
    goTo(h, `${week}T17:00`);
    await queueDueReminders(context);
    // The one written now still counts until it is pushed.
    await h.inIt((tx) =>
      tx
        .update(notifications)
        .set({ pushAfter: sentAt })
        .where(eq(notifications.id, job.notification)),
    );
    expect(await preparePush(context, job)).toBeNull();
    expect(await pushTo(h, context, h.alex)).not.toBeNull();
  });
});

describe('the morning e-mail of whoever gets someone else’s reminders (§2, §5, clarifications)', () => {
  /** What `member`'s morning e-mail lists now, or null if there is none. */
  const listTo = async (
    h: Household,
    context: Parameters<typeof prepareMorningEmail>[0],
    member: string,
  ) => {
    await queueDueEmails({ ...context, queue, logger: recordingLogger() });
    return prepareMorningEmail(context, { household: h.householdId, member });
  };
  const painting = {
    name: 'Paint',
    member: 'Sam',
    start: local('2026-10-12T18:00'),
    end: local('2026-10-14T12:00'),
  };

  it('lists the task to each guardian once, with whose it is, and to nobody else', async () => {
    const { h, context } = await household(['robin', 'alex'], { given: [paint], push: false });
    goTo(h, '2026-10-09T07:30');
    for (const member of [h.robin, h.alex]) await listTo(h, context, member);
    goTo(h, '2026-10-12T07:30');
    for (const member of [h.robin, h.alex]) {
      expect((await listTo(h, context, member))?.reminders).toEqual([painting]);
    }
    for (const day of ['2026-10-13', '2026-10-14']) {
      goTo(h, `${day}T07:30`);
      for (const member of [h.robin, h.alex]) expect(await listTo(h, context, member)).toBeNull();
    }
  });

  it('lists it again to the one whose e-mail failed', async () => {
    const { h, context } = await household(['robin', 'alex'], { given: [paint], push: false });
    goTo(h, '2026-10-09T07:30');
    for (const member of [h.robin, h.alex]) await listTo(h, context, member);
    goTo(h, '2026-10-12T07:30');
    await listTo(h, context, h.alex);
    const email = await listTo(h, context, h.robin);
    if (!email) throw new Error('No e-mail');
    await morningEmailFailed(context, { ...email, household: h.householdId, member: h.robin });
    goTo(h, '2026-10-12T07:35');
    expect((await listTo(h, context, h.robin))?.reminders).toEqual([painting]);
    expect(await listTo(h, context, h.alex)).toBeNull();
  });

  it('doesn’t count as telling them once the task is theirs, the same day or the next', async () => {
    const { h, context } = await household(['alex'], { given: [paint], push: false });
    goTo(h, '2026-10-09T07:30');
    await listTo(h, context, h.alex);
    goTo(h, '2026-10-12T07:30');
    expect((await listTo(h, context, h.alex))?.reminders).toEqual([painting]);
    goTo(h, '2026-10-12T10:00');
    const { assignment, version } = await on(h, week, 'Paint');
    expect(await moveAssignment(h.head, { assignment, version, member: h.alex })).toEqual({
      ok: true,
    });
    const [change] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.kind, 'plan.changed'), eq(notifications.memberId, h.alex))),
    );
    const own = { name: 'Paint', start: painting.start, end: painting.end };
    goTo(h, '2026-10-12T10:05');
    expect(
      await prepareSameDayEmail(context, {
        household: h.householdId,
        notification: change?.id ?? '',
      }),
    ).toMatchObject({ tasks: [own] });
    goTo(h, '2026-10-13T07:30');
    expect((await listTo(h, context, h.alex))?.reminders).toEqual([own]);
    // Whoever was told of it as Sam's is forgotten with that.
    const stored = await h.inIt((tx) => tx.select({ to: occurrences.listedTo }).from(occurrences));
    expect(stored.flatMap(({ to }) => to)).toEqual([h.alex]);
    goTo(h, '2026-10-14T07:30');
    expect(await listTo(h, context, h.alex)).toBeNull();
  });

  it('lists nothing to a head while there is a guardian', async () => {
    const { h, context } = await household(['alex'], { given: [paint], push: false });
    goTo(h, '2026-10-09T07:30');
    await listTo(h, context, h.robin);
    goTo(h, '2026-10-12T07:30');
    expect(await listTo(h, context, h.robin)).toBeNull();
    const stored = await inHousehold(db, h.householdId, (tx) =>
      tx.select({ to: occurrences.listedTo }).from(occurrences),
    );
    expect(stored.flatMap(({ to }) => to)).toEqual([]);
  });
});
