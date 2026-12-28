import { createECDH, randomBytes } from 'node:crypto';
import {
  accounts,
  assignments,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  pushSubscriptions,
  sentPushes,
  sessions,
  tasks,
  suspensions,
  type Database,
  type JobQueue,
  type Jobs,
  unsubscribeTokens,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import type { NotificationKind } from '@householdr/domain';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { endMembership } from '../households/end-membership';
import { leaveHousehold, leaveOptions } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { planningOf } from '../plans/planning';
import { publishPlan } from '../plans/publish-plan';
import { answerSwap, proposeSwap } from '../plans/swaps';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { lockWaits, recordingLogger, settableFlags } from '../testing';
import type { Place } from './daily-ceiling';
import { placeOf } from './testing';
import { prepareMorningEmail, type MorningEmailContext } from './morning-email';
import { preparePush, pushSent } from './push-delivery';
import { prepareSameDayEmail, queueDueSameDayEmails, sameDayEmailFailed } from './same-day-email';
import { unsubscribeLinkWorks } from './unsubscribe';

// Which notifications go at once in an e-mail of their own, as they need the same day (ADR-0014
// §5, clarification), on a real database (TEST-11). Invented households and addresses (TEST-8).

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

const at = (text: string) => Temporal.Instant.from(text);
const week = '2026-10-12';
const [monday, tuesday, sunday] = ['2026-10-12', '2026-10-13', '2026-10-18'] as const;
/** Monday 12 October 2026, 10:00 in Brussels; Tuesday's morning e-mail comes at 07:30. */
const monday10 = at('2026-10-12T08:00:00Z');
const tuesdayMorning = at('2026-10-13T05:30:00Z');

/** Cooking, daily from 17:00 to 19:00, a task at set times (ADR-0004 §4). */
const cook = {
  name: 'Cook',
  duration: 30,
  frequency: 'daily',
  start: monday,
  onMiss: 'lapse',
  when: 'set',
  fromDay: 0,
  fromTime: '17:00',
  toDay: 0,
  toTime: '19:00',
};
const cookOn = (day: string) => ({
  name: 'Cook',
  start: at(`${day}T15:00:00Z`),
  end: at(`${day}T17:00:00Z`),
});

/**
 * Ash Lane, on Monday 12 October at 10:00, with cooking every day, to be done from 17:00 to 19:00,
 * and dishes any time that week, all of it Robin's, its head: Alex has a share of 0. The week was
 * published on Thursday. Neither has push.
 */
const household = async ({ published = true } = {}) => {
  const h = await plannedHousehold(db);
  const added = await addTask(h.head, cook);
  if (!added.ok) throw new Error(`Not added: ${added.error}`);
  await h.task('Dishes', 20, 'daily', monday);
  await h.share(h.alex, 0);
  await draftPlan(h.scheduler, { week });
  if (published) await publishPlan(h.scheduler, { week });
  h.clock.advance(h.clock.now().until(monday10));
  const context: MorningEmailContext = {
    db,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
  };
  const account = async (member: string) => {
    const [row] = await h.inIt((tx) =>
      tx
        .select({ id: accounts.id, email: accounts.email })
        .from(members)
        .innerJoin(accounts, eq(accounts.id, members.accountId))
        .where(eq(members.id, member)),
    );
    if (!row) throw new Error('No account');
    return row;
  };
  return { h, context, robin: await account(h.robin), alex: await account(h.alex) };
};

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

/** Robin, the head, gives `member` a task. */
const give = async (h: PlannedHousehold, member: string, task: string, day: string) => {
  const { id, version } = await assignmentOf(h, task, day);
  expect(await moveAssignment(h.head, { assignment: id, version, member })).toEqual({ ok: true });
};

/** The same-day job of the member's latest notification of `kind`. */
const jobOf = async (h: PlannedHousehold, member: string, kind: NotificationKind) => {
  const rows = await h.inIt((tx) =>
    tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.memberId, member), eq(notifications.kind, kind)))
      .orderBy(notifications.at),
  );
  const last = rows.at(-1);
  if (!last) throw new Error(`No ${kind}`);
  return { household: h.householdId, notification: last.id };
};

/** Robin gives Alex Monday's cooking, and the 5 minutes its notification gathers are over. */
const given = async () => {
  const made = await household();
  const { h } = made;
  await give(h, h.alex, 'Cook', monday);
  h.clock.advance({ minutes: 5 });
  return { ...made, job: await jobOf(h, h.alex, 'plan.changed') };
};

/** What the next morning's e-mail tells the member. */
const nextMorning = async (h: PlannedHousehold, context: MorningEmailContext, member: string) => {
  h.clock.advance(h.clock.now().until(tuesdayMorning));
  const email = await prepareMorningEmail(context, { household: h.householdId, member });
  return email?.notifications.map(({ kind }) => kind) ?? [];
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

/** Turns push on for `account` on a phone it is signed in on, and gives its endpoint. */
const withPush = async (account: string) => {
  const [session] = await db
    .insert(sessions)
    .values({
      userId: account,
      token: `token-${crypto.randomUUID()}`,
      expiresAt: new Date('2026-11-08T08:00:00Z'),
    })
    .returning({ id: sessions.id });
  if (!session) throw new Error('No session');
  const endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`;
  await db.insert(pushSubscriptions).values({
    accountId: account,
    sessionId: session.id,
    endpoint,
    p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  });
  return endpoint;
};

const sentTo = async (account: string) =>
  (await db.select().from(sentPushes).where(eq(sentPushes.accountId, account))).length;
const sendBefore = (account: string, count: number) =>
  db.insert(sentPushes).values(
    Array.from({ length: count }, () => ({
      accountId: account,
      sentAt: new Date('2026-10-12T07:00:00Z'),
    })),
  );

describe('a plan change that gives a fixed task (ADR-0014 §5, clarification)', () => {
  it('comes at once when its first reminder is due before the next morning e-mail, and only then', async () => {
    const { h, context, alex } = await household();
    await give(h, h.alex, 'Cook', monday);
    const job = await jobOf(h, h.alex, 'plan.changed');
    // Not while it gathers changes (§4, clarification).
    h.clock.advance({ minutes: 4 });
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    h.clock.advance({ minutes: 1 });
    expect(await prepareSameDayEmail(context, job)).toEqual({
      account: alex.id,
      place: { id: expect.any(String) as unknown },
      to: alex.email,
      culture: 'en-BE',
      household: 'Ash Lane',
      timeZone: 'Europe/Brussels',
      about: {
        kind: 'plan.changed',
        week: { first: Temporal.PlainDate.from(monday), last: Temporal.PlainDate.from(sunday) },
        count: 1,
      },
      tasks: [cookOn(monday)],
      summaries: [],
      unsubscribe: expect.any(String) as unknown,
    });
    // Once, and not again in the morning.
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    expect(await nextMorning(h, context, h.alex)).toEqual([]);
  });

  it('doesn’t go to a suspended account (§2, clarification)', async () => {
    const { context, alex, job } = await given();
    await suspend(alex.id);
    expect(await prepareSameDayEmail(context, job)).toBeNull();
  });

  it('doesn’t go to a managed account, which has no address of its own (§3, clarification)', async () => {
    const { context, alex, job } = await given();
    await manage(alex.id);
    expect(await prepareSameDayEmail(context, job)).toBeNull();
  });

  it('waits for the morning with a task that morning’s e-mail listed for them', async () => {
    const { h, context } = await household();
    await give(h, h.alex, 'Cook', monday);
    await h.inIt((tx) => tx.update(members).set({ remindersEmailAfter: new Date(0) }));
    const job = { household: h.householdId, member: h.alex };
    expect((await prepareMorningEmail(context, job))?.reminders).toEqual([cookOn(monday)]);
    // Taken from them and, once those changes are gathered, given back.
    h.clock.advance({ minutes: 5 });
    await give(h, h.robin, 'Cook', monday);
    h.clock.advance({ minutes: 5 });
    await give(h, h.alex, 'Cook', monday);
    h.clock.advance({ minutes: 5 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();
  });

  it('waits for the next morning e-mail while they can’t (ADR-0005 §3)', async () => {
    const { h, context } = await household();
    await h.inIt((tx) => tx.update(members).set({ remindersEmailAfter: new Date(0) }));
    // Until the end of Tuesday, so also as Tuesday's e-mail comes.
    expect(await reportUnavailable(h.adult, { member: h.alex, lastDay: tuesday })).toEqual({
      ok: true,
    });
    await give(h, h.alex, 'Cook', monday);
    await give(h, h.alex, 'Cook', '2026-10-14');
    h.clock.advance({ minutes: 5 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();
    // It says that their plan changed; what they can do again is listed once they can.
    expect(await nextMorning(h, context, h.alex)).toEqual(['plan.changed']);
    h.clock.advance({ hours: 24 });
    const job = { household: h.householdId, member: h.alex };
    expect((await prepareMorningEmail(context, job))?.reminders).toEqual([cookOn('2026-10-14')]);
  });

  it('doesn’t wait for that once they live alone (ADR-0036 §2)', async () => {
    const sent = async (on: boolean) => {
      const { h, context } = await household();
      const cannot = await reportUnavailable(h.adult, { member: h.alex, lastDay: tuesday });
      expect(cannot).toEqual({ ok: true });
      await give(h, h.alex, 'Cook', monday);
      h.clock.advance({ minutes: 5 });
      const options = await leaveOptions(h.head);
      const expected = options.ok ? options.expected : '';
      const left = await leaveHousehold(h.head, { shownAs: 'name', expected });
      expect(left).toMatchObject({ ok: true });
      const flags = settableFlags({ 'household-of-one': on });
      const job = await jobOf(h, h.alex, 'plan.changed');
      return (await prepareSameDayEmail({ ...context, flags }, job)) !== null;
    };
    expect(await sent(true)).toBe(true);
    expect(await sent(false)).toBe(false);
  });

  it('waits for the morning with a task for later, or one at no set times', async () => {
    const { h, context } = await household();
    await give(h, h.alex, 'Cook', tuesday);
    await give(h, h.alex, 'Dishes', monday);
    h.clock.advance({ minutes: 5 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();
    expect(await nextMorning(h, context, h.alex)).toEqual(['plan.changed']);
  });

  it('waits when the task was taken from them, or is done', async () => {
    const { h, context } = await given();
    await give(h, h.robin, 'Cook', monday);
    h.clock.advance({ minutes: 5 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();

    const other = await given();
    const { occurrence } = await assignmentOf(other.h, 'Cook', monday);
    await other.h.inIt((tx) =>
      tx.update(occurrences).set({ status: 'done' }).where(eq(occurrences.id, occurrence)),
    );
    expect(await prepareSameDayEmail(other.context, other.job)).toBeNull();
  });

  it('comes for a plan published after the morning e-mail, but not for one before its week', async () => {
    const { h, context } = await household({ published: false });
    await publishPlan(h.scheduler, { week });
    const prepared = await prepareSameDayEmail(context, await jobOf(h, h.robin, 'plan.published'));
    expect(prepared).toMatchObject({
      about: { kind: 'plan.published' },
      tasks: [cookOn(monday)],
    });

    const early = await household();
    early.h.clock.advance(early.h.clock.now().until(at('2026-10-08T08:00:00Z')));
    const job = await jobOf(early.h, early.h.robin, 'plan.published');
    expect(await prepareSameDayEmail(early.context, job)).toBeNull();
  });

  it('never lists what a leave moved to them since their plan was published (ADR-0018 §8)', async () => {
    const { h, context } = await household({ published: false });
    // Alex has Monday's cooking in the draft.
    await give(h, h.alex, 'Cook', monday);
    await publishPlan(h.scheduler, { week });
    expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
    const mine = await h.plan(week);
    expect(mine?.rows.find((r) => r.task === 'Cook' && r.date === monday)?.member).toBe('Robin');
    const job = await jobOf(h, h.robin, 'plan.published');
    expect(await prepareSameDayEmail(context, job)).toBeNull();
  });

  /** Robin leaves, with Alex a head by then, so Alex gets what was Robin’s. */
  const robinLeaves = async (h: PlannedHousehold) => {
    await h.inIt((tx) =>
      tx.update(members).set({ role: 'head', sharePercent: 100 }).where(eq(members.id, h.alex)),
    );
    expect(await leaveHousehold(h.head, { shownAs: 'name' })).toEqual({ ok: true });
  };
  const cookIs = async (h: PlannedHousehold) =>
    (await h.plan(week))?.rows.find((r) => r.task === 'Cook' && r.date === monday)?.member;

  it('never lists a task a head took from them, and gave back by leaving (ADR-0018 §8)', async () => {
    const { h, context } = await household({ published: false });
    await give(h, h.alex, 'Cook', monday);
    await publishPlan(h.scheduler, { week });
    h.clock.advance({ minutes: 1 });
    // Robin takes tonight's cooking from Alex, then leaves within the 5 minutes.
    await give(h, h.robin, 'Cook', monday);
    h.clock.advance({ minutes: 2 });
    await robinLeaves(h);
    expect(await cookIs(h)).toBe('Alex');
    h.clock.advance({ minutes: 3 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();
    // Nor does the published plan's, which gave it to them, as it moved since.
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.published'))).toBeNull();
  });

  it('never lists a task moved to a third member, who then leaves (ADR-0018 §8)', async () => {
    const { h, context } = await household({ published: false });
    await give(h, h.alex, 'Cook', monday);
    await publishPlan(h.scheduler, { week });
    const { id: sam } = await h.inIt(async (tx) => {
      const [row] = await tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name: 'Sam',
          role: 'adult',
          joinedAt: new Date('2026-10-01T00:00:00Z'),
        })
        .returning({ id: members.id });
      if (!row) throw new Error('No member');
      return row;
    });
    await h.share(h.robin, 0);
    await h.share(h.alex, 100);
    await give(h, sam, 'Cook', monday);
    h.clock.advance({ minutes: 1 });
    // Sam's membership ends as a leave does: silently.
    await h.inIt(async (tx) =>
      endMembership(
        tx,
        { householdId: h.householdId, planning: await planningOf(tx), now: h.clock.now() },
        sam,
        { showsName: true },
      ),
    );
    expect(await cookIs(h)).toBe('Alex');
    h.clock.advance({ minutes: 4 });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'plan.changed'))).toBeNull();
  });

  it('never lists, in a later try, a task that a leave has moved back since (ADR-0018 §8)', async () => {
    const { h, context, alex, job } = await given();
    const prepared = await prepareSameDayEmail(context, job);
    expect(prepared).toMatchObject({ tasks: [cookOn(monday)] });
    await sameDayEmailFailed(context, {
      ...job,
      account: alex.id,
      place: placeOf(prepared),
      summaries: [],
    });
    // It gave Alex the cooking, which Robin takes back and leaves behind.
    h.clock.advance({ minutes: 2 });
    await give(h, h.robin, 'Cook', monday);
    h.clock.advance({ minutes: 1 });
    await robinLeaves(h);
    expect(await cookIs(h)).toBe('Alex');
    h.clock.advance({ minutes: 2 });
    expect(await prepareSameDayEmail(context, job)).toBeNull();
  });

  it('lists what several changes within the 5 minutes gave them, less what was taken back', async () => {
    const { h, context } = await household();
    await give(h, h.alex, 'Cook', monday);
    await give(h, h.alex, 'Dishes', monday);
    h.clock.advance({ minutes: 1 });
    await give(h, h.robin, 'Dishes', monday);
    h.clock.advance({ minutes: 4 });
    const job = await jobOf(h, h.alex, 'plan.changed');
    const [stored] = await h.inIt((tx) =>
      tx
        .select({ given: notifications.given })
        .from(notifications)
        .where(eq(notifications.id, job.notification)),
    );
    const { id, version } = await assignmentOf(h, 'Cook', monday);
    expect(stored?.given).toEqual({ [id]: version });
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ tasks: [cookOn(monday)] });
  });

  it('waits while the household is away, when no reminder comes (ADR-0005 §5)', async () => {
    const { h, context, job } = await given();
    await h.away(monday, monday);
    expect(await prepareSameDayEmail(context, job)).toBeNull();
  });
});

describe('a swap (ADR-0014 §5, clarification)', () => {
  const offer = async (h: PlannedHousehold, task: string, day: string) => {
    const { id } = await assignmentOf(h, task, day);
    const proposed = await proposeSwap(h.head, { from: h.robin, give: id, to: h.alex });
    if (!proposed.ok) throw new Error(proposed.error);
    return proposed.swapId;
  };

  it('proposed comes at once when a task in it closes before the next morning e-mail', async () => {
    const { h, context } = await household();
    await offer(h, 'Cook', monday);
    expect(
      await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed')),
    ).toMatchObject({
      about: {
        kind: 'swap.proposed',
        member: 'Robin',
        give: { name: 'Cook' },
        take: null,
        applies: true,
      },
      tasks: [cookOn(monday)],
    });
    h.clock.advance({ minutes: 1 });
    await offer(h, 'Cook', tuesday);
    expect(await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed'))).toBeNull();
  });

  it('names a task that follows its template by it, for the worker to say (ADR-0016 §6)', async () => {
    const { h, context } = await household();
    await offer(h, 'Cook', monday);
    await h.inIt((tx) =>
      tx.update(tasks).set({ name: null, template: 'cook-dinner' }).where(eq(tasks.name, 'Cook')),
    );
    const template = 'cook-dinner';
    const { start, end } = cookOn(monday);
    const sent = await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed'));
    expect(sent?.about).toMatchObject({ kind: 'swap.proposed', give: { template }, take: null });
    expect(sent?.tasks).toEqual([{ template, start, end }]);
  });

  it('proposed comes at once on the week’s last day for a task any time that week, in quiet hours too', async () => {
    const { h, context } = await household();
    h.clock.advance(h.clock.now().until(at('2026-10-18T20:00:00Z')));
    await offer(h, 'Dishes', monday);
    expect(
      await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed')),
    ).toMatchObject({ about: { kind: 'swap.proposed', give: { name: 'Dishes' } }, tasks: [] });
  });

  it('proposed comes at once for a daily task on its day, which the morning would be too late for (ADR-0038)', async () => {
    const { h, context } = await household();
    const mails = async (day: string) => {
      h.clock.advance({ minutes: 1 });
      await offer(h, 'Dishes', day);
      return prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed'));
    };
    expect(await mails(tuesday)).toBeNull();
    expect(await mails(monday)).toMatchObject({ about: { give: { name: 'Dishes' } }, tasks: [] });
    // A day gone by can be done until the week ends (ADR-0038 §3), so it waits until then.
    h.clock.advance(h.clock.now().until(at('2026-10-15T08:00:00Z')));
    expect(await mails('2026-10-13')).toBeNull();
  });

  it('proposed comes at once on the week’s last day for an earlier day’s, which closes with the week (ADR-0038 §3)', async () => {
    const { h, context } = await household();
    h.clock.advance(h.clock.now().until(at('2026-10-18T10:00:00Z')));
    await offer(h, 'Dishes', monday);
    expect(
      await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed')),
    ).toMatchObject({ about: { give: { name: 'Dishes' } } });
  });

  it('proposed lists no window for a fixed task carried over, which is any time that week (ADR-0002 §2)', async () => {
    const { h, context } = await household();
    // Cooking of the Monday before, rolled over: it closes with this week, long after its window.
    const { occurrence } = await assignmentOf(h, 'Cook', monday);
    await h.inIt(async (tx) => {
      await tx
        .update(assignments)
        .set({
          windowStart: new Date('2026-10-11T22:00:00Z'),
          windowEnd: new Date('2026-10-18T22:00:00Z'),
        })
        .where(eq(assignments.occurrenceId, occurrence));
      await tx
        .update(occurrences)
        .set({
          date: '2026-10-05',
          windowStart: new Date('2026-10-05T15:00:00Z'),
          windowEnd: new Date('2026-10-05T17:00:00Z'),
        })
        .where(eq(occurrences.id, occurrence));
    });
    h.clock.advance(h.clock.now().until(at('2026-10-18T18:00:00Z')));
    await offer(h, 'Cook', '2026-10-05');
    expect(
      await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.proposed')),
    ).toMatchObject({ about: { give: { name: 'Cook' } }, tasks: [] });
  });

  it('proposed is dropped once it closed', async () => {
    const { h, context } = await household();
    const swap = await offer(h, 'Cook', monday);
    const job = await jobOf(h, h.alex, 'swap.proposed');
    expect(await answerSwap(h.adult, { swap, accept: false })).toEqual({ ok: true });
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    expect(await nextMorning(h, context, h.alex)).toEqual([]);
  });

  it('accepted comes at once when the trade gives its proposer a fixed task to do', async () => {
    const { h, context } = await household();
    await give(h, h.alex, 'Dishes', monday);
    const [mine, theirs] = [
      await assignmentOf(h, 'Dishes', monday),
      await assignmentOf(h, 'Cook', monday),
    ];
    const proposed = await proposeSwap(h.adult, {
      from: h.alex,
      give: mine.id,
      to: h.robin,
      take: theirs.id,
    });
    if (!proposed.ok) throw new Error(proposed.error);
    await answerSwap(h.head, { swap: proposed.swapId, accept: true });
    expect(
      await prepareSameDayEmail(context, await jobOf(h, h.alex, 'swap.accepted')),
    ).toMatchObject({
      about: { kind: 'swap.accepted', member: 'Robin', give: { name: 'Dishes' } },
      tasks: [cookOn(monday)],
    });
  });

  it('accepted waits when it was a hand-off, which gives its proposer nothing', async () => {
    const { h, context } = await household();
    const swap = await offer(h, 'Cook', monday);
    await answerSwap(h.adult, { swap, accept: true });
    expect(await prepareSameDayEmail(context, await jobOf(h, h.robin, 'swap.accepted'))).toBeNull();
    expect(await nextMorning(h, context, h.robin)).toEqual(['swap.accepted']);
  });
});

describe('who gets a same-day e-mail (ADR-0014 §3, §5)', () => {
  it('a member who chose e-mail as well as push, though push works', async () => {
    const { context, alex, job } = await given();
    await withPush(alex.id);
    await choose(alex.id, { channels: { 'plan.changed': 'push-and-email' } });
    expect(await prepareSameDayEmail(context, job)).not.toBeNull();
  });

  it('nobody whose push works, who turned the fallback off, or a child', async () => {
    const pushed = await given();
    await withPush(pushed.alex.id);
    expect(await prepareSameDayEmail(pushed.context, pushed.job)).toBeNull();
    const without = await given();
    await choose(without.alex.id, { emailFallback: false });
    expect(await prepareSameDayEmail(without.context, without.job)).toBeNull();
    const child = await given();
    await child.h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2014-05-01' })
        .where(eq(members.id, child.h.alex)),
    );
    expect(await prepareSameDayEmail(child.context, child.job)).toBeNull();
  });

  it('a member whose only device the push service no longer knows', async () => {
    const { h, context, alex, job } = await given();
    const endpoint = await withPush(alex.id);
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    const pushed = await preparePush(context, job);
    await pushSent(context, {
      ...job,
      account: alex.id,
      place: placeOf(pushed),
      outcomes: [{ endpoint, outcome: 'gone' }],
    });
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ tasks: [cookOn(monday)] });
    expect(await nextMorning(h, context, h.alex)).toEqual([]);
  });

  it('nobody from another household’s job', async () => {
    const { context, job } = await given();
    const other = await household();
    const elsewhere = { ...job, household: other.h.householdId };
    expect(await prepareSameDayEmail(context, elsewhere)).toBeNull();
    expect(await prepareSameDayEmail(context, job)).not.toBeNull();
  });
});

describe('the daily ceiling (ADR-0014 §4–§5, clarifications)', () => {
  it('makes one beyond the day’s 5 wait for the morning e-mail', async () => {
    const { h, context, alex, job } = await given();
    await sendBefore(alex.id, 5);
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    expect(await nextMorning(h, context, h.alex)).toEqual(['plan.changed']);
  });

  it('goes first, leaving no room for the reminders still to be pushed that day (§5, clarification)', async () => {
    // Alex's cooking has 2 reminders to come, and of the day's 5, `sent` went.
    const sends = async (sent: number) => {
      const { context, alex, job } = await given();
      await withPush(alex.id);
      await choose(alex.id, { channels: { 'plan.changed': 'push-and-email' } });
      await sendBefore(alex.id, sent);
      // Its push still leaves them room, so it is dropped; the e-mail then goes on its own.
      const pushed = await preparePush(context, job);
      return [pushed !== null, (await prepareSameDayEmail(context, job)) !== null];
    };
    expect(await sends(2)).toEqual([true, true]);
    expect(await sends(3)).toEqual([false, true]);
    expect(await sends(4)).toEqual([false, true]);
    expect(await sends(5)).toEqual([false, false]);
  });

  it('counts a notification once, pushed and e-mailed alike', async () => {
    const { context, alex, job } = await given();
    const endpoint = await withPush(alex.id);
    await choose(alex.id, { channels: { 'plan.changed': 'push-and-email' } });
    await sendBefore(alex.id, 4);
    // Its e-mail is the fifth, and its push, the same notification, no sixth.
    expect(await prepareSameDayEmail(context, job)).not.toBeNull();
    expect(await sentTo(alex.id)).toBe(5);
    const pushed = await preparePush(context, job);
    await pushSent(context, {
      ...job,
      account: alex.id,
      place: placeOf(pushed),
      outcomes: [{ endpoint, outcome: 'sent' }],
    });
    expect(await sentTo(alex.id)).toBe(5);
  });
});

describe('the unsubscribe link of a same-day e-mail (ADR-0014 §6, ADR-0017 §4, clarifications)', () => {
  it('expires at the end of a day in UTC, so its expiry doesn’t show when it went (ADR-0012 §5)', async () => {
    const { context, alex, job } = await given();
    expect(await prepareSameDayEmail(context, job)).not.toBeNull();
    const [stored] = await db
      .select({ expiresAt: unsubscribeTokens.expiresAt })
      .from(unsubscribeTokens)
      .where(eq(unsubscribeTokens.accountId, alex.id));
    expect(stored?.expiresAt.toISOString()).toMatch(/T00:00:00\.000Z$/);
  });

  it('waits for a change of the account that drops its links, and is for the new address', async () => {
    const { h, context, alex, job } = await given();
    const address = `new-${alex.id}@example.org`;
    const changing = await db.$client.connect();
    let preparing;
    try {
      // As confirming a new address does: the account, and then its links.
      await changing.query('begin');
      await changing.query('select from auth.accounts where id = $1 for update', [alex.id]);
      preparing = prepareSameDayEmail(context, job);
      while ((await lockWaits(db)) < 1) await new Promise((resolve) => setTimeout(resolve, 5));
      await changing.query('update auth.accounts set email = $2 where id = $1', [alex.id, address]);
      await changing.query('delete from auth.unsubscribe_tokens where account_id = $1', [alex.id]);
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
});

describe('a place in the daily ceiling (ADR-0014 §4–§5, clarifications)', () => {
  it('goes to one of two notifications decided at the same moment, pushed and e-mailed', async () => {
    const { h, context, alex, job: changed } = await given();
    await withPush(alex.id);
    await choose(alex.id, { channels: { 'plan.changed': 'email' } });
    await sendBefore(alex.id, 4);
    const { id } = await assignmentOf(h, 'Dishes', monday);
    const proposed = await proposeSwap(h.head, { from: h.robin, give: id, to: h.alex });
    expect(proposed.ok).toBe(true);
    const offered = await jobOf(h, h.alex, 'swap.proposed');
    // Both come to the last place while something else holds the account, then go on together.
    const both = await db.transaction(async (tx) => {
      await tx
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.id, alex.id))
        .for('no key update');
      const deciding = [preparePush(context, offered), prepareSameDayEmail(context, changed)];
      while ((await lockWaits(db)) < 2) await new Promise((resolve) => setTimeout(resolve, 5));
      return { deciding };
    });
    const sent = (await Promise.all(both.deciding)).filter((prepared) => prepared !== null);
    expect(sent).toHaveLength(1);
    expect(await sentTo(alex.id)).toBe(5);
  });

  it('is given back when neither the push nor the e-mail went out, and only then', async () => {
    const { h, context, alex, job } = await given();
    const endpoint = await withPush(alex.id);
    await choose(alex.id, { channels: { 'plan.changed': 'push-and-email' } });
    const pushFailed = (place: Place) =>
      pushSent(context, {
        ...job,
        account: alex.id,
        place,
        outcomes: [{ endpoint, outcome: 'failed' }],
      });
    const email = placeOf(await prepareSameDayEmail(context, job));
    const push = placeOf(await preparePush(context, job));
    expect(await sentTo(alex.id)).toBe(1);
    // The e-mail went, so the notification keeps its place without its push.
    await pushFailed(push);
    expect(await sentTo(alex.id)).toBe(1);
    h.clock.advance({ minutes: 5 });
    const again = placeOf(await preparePush(context, job));
    await sameDayEmailFailed(context, { ...job, account: alex.id, place: email, summaries: [] });
    expect(await sentTo(alex.id)).toBe(1);
    await pushFailed(again);
    expect(await sentTo(alex.id)).toBe(0);
  });

  it('is its own, not one that another notification took since', async () => {
    const { context, alex, job } = await given();
    const place = placeOf(await prepareSameDayEmail(context, job));
    const later = new Date('2026-10-12T15:59:00Z');
    await db.insert(sentPushes).values({ accountId: alex.id, sentAt: later });
    await sameDayEmailFailed(context, { ...job, account: alex.id, place, summaries: [] });
    const kept = await db.select().from(sentPushes).where(eq(sentPushes.accountId, alex.id));
    expect(kept.map((row) => row.sentAt)).toEqual([later]);
  });
});

describe('the jobs of same-day e-mails (ADR-0014 §7)', () => {
  const waitingFor = async (household: string) => {
    const jobs = await queue.fetch<Jobs['same-day-email']>('same-day-email', { batchSize: 100 });
    return jobs.filter((j) => j.data.household === household).map((j) => j.data);
  };

  it('are queued once a notification is ready, once, by its key, while switched on', async () => {
    const { h, context, job } = await given();
    const logger = recordingLogger();
    const without = { ...context, flags: settableFlags({ 'morning-email': false }) };
    await queueDueSameDayEmails({ ...without, queue, logger });
    expect(await waitingFor(h.householdId)).toEqual([]);
    await queueDueSameDayEmails({ ...context, queue, logger });
    await queueDueSameDayEmails({ ...context, queue, logger });
    const theirs = (await waitingFor(h.householdId)).filter(
      (j) => j.notification === job.notification,
    );
    expect(theirs).toEqual([job]);
  });

  it('are queued for the others after an error in one household (CODE-3)', async () => {
    const [one, two, three] = [await given(), await given(), await given()];
    // Whichever comes first, one that fails comes before another.
    const refused = [one.h.householdId, two.h.householdId];
    const failing: Pick<JobQueue, 'send'> = {
      send: (...args: unknown[]) => {
        const { household: of } = args[1] as Jobs['same-day-email'];
        if (refused.includes(of)) throw new Error('Not queued.');
        return (queue.send as (...sent: unknown[]) => Promise<string | null>)(...args);
      },
    };
    const logger = recordingLogger();
    const context = { ...three.context, queue: failing as JobQueue, logger };
    await expect(queueDueSameDayEmails(context)).rejects.toThrow(
      /^same-day-emails\.failed: 2 of \d+ households$/,
    );
    expect(await waitingFor(three.h.householdId)).toContainEqual(three.job);
    expect(new Set(logger.lines.map(({ fields }) => fields.household))).toEqual(new Set(refused));
  });

  it('send none while switched off: it waits for the morning e-mail', async () => {
    const { h, context } = await household({ published: false });
    await publishPlan(h.scheduler, { week });
    const off = { ...context, flags: settableFlags({ 'morning-email': false }) };
    expect(await prepareSameDayEmail(off, await jobOf(h, h.robin, 'plan.published'))).toBeNull();
    expect(await nextMorning(h, context, h.robin)).toEqual(['plan.published']);
  });

  it('try a failed one again in 5 minutes, or leave it to a morning e-mail that comes first', async () => {
    const { h, context, alex, job } = await given();
    const first = await prepareSameDayEmail(context, job);
    await sameDayEmailFailed(context, {
      ...job,
      account: alex.id,
      place: placeOf(first),
      summaries: [],
    });
    h.clock.advance({ minutes: 4 });
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    h.clock.advance({ minutes: 1 });
    const second = await prepareSameDayEmail(context, job);
    await sameDayEmailFailed(context, {
      ...job,
      account: alex.id,
      place: placeOf(second),
      summaries: [],
    });
    h.clock.advance(h.clock.now().until(tuesdayMorning));
    expect(await prepareSameDayEmail(context, job)).toBeNull();
    expect(await nextMorning(h, context, h.alex)).toEqual(['plan.changed']);
  });
});
