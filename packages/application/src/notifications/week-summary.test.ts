import { createECDH, randomBytes } from 'node:crypto';
import {
  assignments,
  members,
  notifications,
  occurrences,
  pushSubscriptions,
  sessions,
  suspensions,
  tasks,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { closeHousehold } from '../households/closing';
import { leaveHousehold } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { recordingLogger, settableFlags } from '../testing';
import { forgetListedReminders } from './expired';
import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type MorningEmailContext,
} from './morning-email';
import { changeNotificationPreferences, notificationPreferencesOf } from './preferences';
import { prepareSameDayEmail, sameDayEmailFailed } from './same-day-email';
import { unsubscribe } from './unsubscribe';

// The weekly summary: what a member who chose it has to do in the plan just published, in the next
// morning e-mail (ADR-0014 §2, clarification), on a real database and queue (TEST-11). Invented
// households and addresses (TEST-8). Times are Brussels'.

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

const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const day = (text: string) => Temporal.PlainDate.from(text);

const week = '2026-10-12';
const days = { first: day(week), last: day('2026-10-18') };
/** Every Monday from 17:00 to 19:00, a task at set times (ADR-0004 §4). */
const bins = {
  name: 'Bins',
  duration: 30,
  frequency: 'weekly',
  start: week,
  onMiss: 'lapse',
  when: 'set',
  fromDay: 0,
  fromTime: '17:00',
  toDay: 0,
  toTime: '19:00',
};
const binsOn = (date: string) => ({
  task: { name: 'Bins' },
  start: local(`${date}T17:00`),
  end: local(`${date}T19:00`),
});
/** Once a week, without set times, so any day of the week will do (ADR-0004 §4). */
const windows = { task: { name: 'Windows' }, day: null };

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

/** Ticks or unticks the summary on the settings page, as `account` does now. */
const choose = async (h: PlannedHousehold, account: string, weekSummary = true, more = {}) => {
  const context = { db, clock: h.clock, account };
  const saved = await notificationPreferencesOf(context);
  if (!saved.ok) throw new Error(saved.error);
  const { channels, version } = saved.preferences;
  const quiet = { quietStart: '21:30', quietEnd: '07:30', overviewAt: '07:30' };
  const form = { ...channels, ...quiet, emailFallback: true, weekSummary, version, ...more };
  expect(await changeNotificationPreferences(context, form)).toEqual({ ok: true });
};

const goTo = (h: PlannedHousehold, time: string) => {
  h.clock.advance(h.clock.now().until(local(time)));
};
const plan = async (h: PlannedHousehold, start = week) => {
  expect(await draftPlan(h.scheduler, { week: start })).toMatchObject({ ok: true });
  expect(await publishPlan(h.scheduler, { week: start })).toEqual({ ok: true });
};

/**
 * Ash Lane on Thursday 8 October 2026, 10:00, with bins on Mondays from 17:00 to 19:00 and windows
 * on Wednesdays, all Alex's: Robin, its head, has a share of 0. Alex chose the summary, unless
 * `chosen` is off, and then the week of 12 October was published, unless `published` is off. Nobody
 * has push.
 */
const household = async ({ chosen = true, published = true } = {}) => {
  const h = await plannedHousehold(db);
  const added = await addTask(h.head, bins);
  if (!added.ok) throw new Error(`Not added: ${added.error}`);
  await h.task('Windows', 40, 'weekly', '2026-10-14');
  await h.share(h.robin, 0);
  const alex = await accountOf(h, h.alex);
  if (chosen) await choose(h, alex);
  if (published) await plan(h);
  const context: MorningEmailContext = {
    db,
    clock: h.clock,
    flags: settableFlags({ reminders: false }),
    pushOffered: true,
  };
  return { h, alex, context };
};

/** The morning e-mail's job for `member`, if the tick queues one now. */
const queued = async (context: MorningEmailContext, member: string) => {
  await queueDueEmails({ ...context, queue, logger });
  const jobs = await queue.fetch<Jobs['morning-email']>('morning-email', { batchSize: 100 });
  if (jobs.length > 0) {
    await queue.complete(
      'morning-email',
      jobs.map(({ id }) => id),
    );
  }
  return jobs.map(({ data }) => data).find((data) => data.member === member);
};

/** The morning e-mail to `member` as it is decided now, if the tick queues one. */
const morning = async (context: MorningEmailContext, member: string) => {
  const job = await queued(context, member);
  return job ? prepareMorningEmail(context, job) : null;
};

/** The assignment of `task`, whose only one it is. */
const assignmentOf = async (h: PlannedHousehold, task: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ id: assignments.id, version: assignments.version, occurrence: occurrences.id })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(eq(tasks.name, task)),
  );
  if (!row) throw new Error(`No ${task}`);
  return row;
};

describe('the weekly summary (ADR-0014 §2, clarification)', () => {
  it('joins the next morning e-mail once, in place of saying that the plan is published', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-09T07:29');
    expect(await morning(context, h.alex)).toBeNull();
    goTo(h, '2026-10-09T07:30');
    expect(await morning(context, h.alex)).toMatchObject({
      summaries: [{ week: days, tasks: [windows, binsOn(week)] }],
      notifications: [],
    });
    expect(await morning(context, h.alex)).toBeNull();
    goTo(h, '2026-10-10T07:30');
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('goes to nobody who didn’t choose it, who hears that the plan is published', async () => {
    const { h, context } = await household({ chosen: false });
    goTo(h, '2026-10-09T07:30');
    expect(await morning(context, h.alex)).toMatchObject({
      summaries: [],
      notifications: [{ kind: 'plan.published' }],
    });
  });

  it('starts with the next plan published after they chose it', async () => {
    const { h, alex, context } = await household({ chosen: false });
    goTo(h, '2026-10-08T12:00');
    await choose(h, alex);
    goTo(h, '2026-10-09T07:30');
    expect(await morning(context, h.alex)).toMatchObject({ summaries: [] });
    expect(await morning(context, h.alex)).toBeNull();
    // The next, published on Friday 16 October. Nobody did the windows, which go on to that week.
    goTo(h, '2026-10-16T12:00');
    await plan(h, '2026-10-19');
    goTo(h, '2026-10-17T07:30');
    const next = await morning(context, h.alex);
    expect(next?.summaries).toEqual([
      {
        week: { first: day('2026-10-19'), last: day('2026-10-25') },
        tasks: expect.arrayContaining([binsOn('2026-10-19')]) as unknown,
      },
    ]);
  });

  it('says of a task from an earlier week that any day will do, as the plan does', async () => {
    const { h, context } = await household({ published: false });
    await h.oneOff('Attic', 60, '2026-10-14');
    await plan(h);
    goTo(h, '2026-10-20T12:00');
    await plan(h, '2026-10-19');
    goTo(h, '2026-10-21T07:30');
    const summary = (await morning(context, h.alex))?.summaries[0];
    expect(summary?.tasks).toContainEqual({ task: { name: 'Attic' }, day: null });
  });

  it('says so of one at set times that was carried over (ADR-0002 §2, clarification)', async () => {
    const { h, context } = await household({ published: false });
    const parcels = { ...bins, name: 'Parcels', frequency: 'monthly', onMiss: 'roll over' };
    expect(await addTask(h.head, parcels)).toMatchObject({ ok: true });
    await plan(h);
    goTo(h, '2026-10-20T12:00');
    await plan(h, '2026-10-19');
    goTo(h, '2026-10-21T07:30');
    const summary = (await morning(context, h.alex))?.summaries[0];
    expect(summary?.tasks).toContainEqual({ task: { name: 'Parcels' }, day: null });
  });

  it('says so of a task that comes once a week, not of one that comes more often (ADR-0038 §1)', async () => {
    const { h, context } = await household({ published: false });
    await h.task('Dishes', 10, 'daily', '2026-10-16');
    await plan(h);
    goTo(h, '2026-10-09T07:30');
    const dishes = ['2026-10-16', '2026-10-17', '2026-10-18'].map((date) => ({
      task: { name: 'Dishes' },
      day: day(date),
    }));
    expect((await morning(context, h.alex))?.summaries).toEqual([
      { week: days, tasks: [windows, binsOn(week), ...dishes] },
    ]);
  });

  it('says the day of a one-off that can’t wait until the end of the week', async () => {
    const { h, context } = await household({ published: false });
    await h.oneOff('Attic', 60, '2026-10-14');
    await h.oneOff('Parcel', 10, '2026-10-14', { deadline: '2026-10-15' });
    await plan(h);
    goTo(h, '2026-10-09T07:30');
    const tasks = (await morning(context, h.alex))?.summaries[0]?.tasks;
    expect(tasks).toContainEqual({ task: { name: 'Attic' }, day: null });
    expect(tasks).toContainEqual({ task: { name: 'Parcel' }, day: day('2026-10-14') });
  });

  it('says from which day one counted from when it was last done is due (ADR-0004 §8)', async () => {
    const { h, context } = await household({ published: false });
    await h.sinceLastDone('Laundry', 30, { count: 9, unit: 'days' }, '2026-10-15');
    await h.sinceLastDone('Dust', 30, { count: 9, unit: 'days' }, week);
    await plan(h);
    goTo(h, '2026-10-09T07:30');
    const tasks = (await morning(context, h.alex))?.summaries[0]?.tasks;
    expect(tasks).toContainEqual({ task: { name: 'Laundry' }, dueFrom: day('2026-10-15') });
    expect(tasks).toContainEqual({ task: { name: 'Dust' }, day: null });
  });

  it('keeps the day of the one time of such a task that is theirs', async () => {
    const { h, context } = await household({ published: false });
    await h.task('Dishes', 10, 'daily', '2026-10-17');
    await plan(h);
    // Saturday's is Robin's; Sunday's is still for Sunday.
    await h.inIt((tx) =>
      tx
        .update(assignments)
        .set({ memberId: h.robin })
        .where(
          inArray(
            assignments.occurrenceId,
            tx
              .select({ id: occurrences.id })
              .from(occurrences)
              .where(eq(occurrences.date, '2026-10-17')),
          ),
        ),
    );
    goTo(h, '2026-10-09T07:30');
    const summary = (await morning(context, h.alex))?.summaries[0];
    expect(summary?.tasks.slice(2)).toEqual([{ task: { name: 'Dishes' }, day: days.last }]);
  });

  it('comes to a head who published the plan early, who isn’t told that they did', async () => {
    const { h, context } = await household({ published: false });
    await h.share(h.robin, 100);
    await h.share(h.alex, 0);
    await choose(h, await accountOf(h, h.robin));
    await draftPlan(h.scheduler, { week });
    const draft = await h.plan(week);
    expect(await publishPlan(h.head, { week, version: draft?.version })).toEqual({ ok: true });
    goTo(h, '2026-10-09T07:30');
    expect(await morning(context, h.robin)).toMatchObject({ summaries: [{ week: days }] });
  });

  it('comes by e-mail to a member who has push, whose push still says it is published', async () => {
    const { h, alex, context } = await household();
    const [session] = await db
      .insert(sessions)
      .values({
        userId: alex,
        token: crypto.randomUUID(),
        expiresAt: new Date('2026-12-08T08:00:00Z'),
      })
      .returning({ id: sessions.id });
    if (!session) throw new Error('No session');
    await db.insert(pushSubscriptions).values({
      accountId: alex,
      sessionId: session.id,
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
    });
    goTo(h, '2026-10-09T07:30');
    expect(await morning(context, h.alex)).toMatchObject({
      summaries: [{ week: days }],
      notifications: [],
    });
  });

  it('lists what they still have to do then, and doesn’t come with nothing left', async () => {
    const { h, context } = await household();
    const { id, version } = await assignmentOf(h, 'Windows');
    const moved = await moveAssignment(h.head, { assignment: id, version, member: h.robin });
    expect(moved).toEqual({ ok: true });
    goTo(h, '2026-10-09T07:30');
    const first = await morning(context, h.alex);
    expect(first?.summaries).toEqual([{ week: days, tasks: [binsOn(week)] }]);

    // With everything done, the e-mail says that the plan is published, as to anyone.
    const done = await household({ published: false });
    goTo(done.h, '2026-10-12T10:00');
    await plan(done.h);
    for (const task of ['Bins', 'Windows']) {
      const { occurrence } = await assignmentOf(done.h, task);
      expect(await completeOccurrence(done.h.adult, { occurrence })).toMatchObject({ ok: true });
    }
    goTo(done.h, '2026-10-13T07:30');
    expect(await morning(done.context, done.h.alex)).toMatchObject({
      summaries: [],
      notifications: [{ kind: 'plan.published' }],
    });
    expect(await morning(done.context, done.h.alex)).toBeNull();
  });

  it('leaves out work that came to them without notice that day (ADR-0018 §8)', async () => {
    const { h, context } = await household({ published: false });
    // Everything is Robin's, but Alex chose the summary too and has a task of their own.
    await h.inIt((tx) => tx.update(members).set({ role: 'head' }).where(eq(members.id, h.alex)));
    await plan(h);
    const { id } = await assignmentOf(h, 'Windows');
    await h.inIt((tx) =>
      tx.update(assignments).set({ memberId: h.robin }).where(eq(assignments.id, id)),
    );
    goTo(h, '2026-10-09T01:00');
    expect(await leaveHousehold(h.head, { shownAs: 'name' })).toEqual({ ok: true });
    expect((await h.plan(week))?.rows.map(({ member }) => member)).toEqual(['Alex', 'Alex']);
    goTo(h, '2026-10-09T07:30');
    const summaries = (await morning(context, h.alex))?.summaries;
    expect(summaries).toEqual([{ week: days, tasks: [binsOn(week)] }]);
  });

  it('lists what nobody has for someone who lives alone, from the day after (ADR-0036 §2)', async () => {
    /** What Robin's summary of Friday lists, when nobody has the tasks and Alex left at `left`. */
    const listed = async (left: string | null) => {
      const { h, context } = await household({ published: false });
      await choose(h, await accountOf(h, h.robin));
      await plan(h);
      const nobody = { memberId: null, cost: null, reason: null };
      await h.inIt((tx) =>
        tx.update(assignments).set({ ...nobody, unassignedCause: 'nobody eligible' }),
      );
      if (left) {
        goTo(h, left);
        expect(await leaveHousehold(h.adult, { shownAs: 'name' })).toEqual({ ok: true });
      }
      goTo(h, '2026-10-09T07:30');
      return (await morning(context, h.robin))?.summaries ?? [];
    };
    expect(await listed('2026-10-08T12:00')).toEqual([
      { week: days, tasks: [windows, binsOn(week)] },
    ]);
    expect(await listed('2026-10-09T07:00')).toEqual([]);
    expect(await listed(null)).toEqual([]);
  });

  it('goes to no child, and to no suspended account', async () => {
    const child = await household();
    await child.h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2012-03-01' })
        .where(eq(members.id, child.h.alex)),
    );
    goTo(child.h, '2026-10-09T07:30');
    expect(await morning(child.context, child.h.alex)).toBeNull();
    // Nor is one looked at again every minute.
    expect(await queued(child.context, child.h.alex)).toBeUndefined();

    const suspended = await household();
    await db.insert(suspensions).values({
      accountId: suspended.alex,
      reason: 'taken-over',
      caseNumber: '1',
      suspendedAt: new Date('2026-10-08T08:00:00Z'),
    });
    goTo(suspended.h, '2026-10-09T07:30');
    expect(await morning(suspended.context, suspended.h.alex)).toBeNull();
  });

  it('doesn’t go while the morning e-mail is off (ADR-0015 §4)', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-09T07:30');
    const flags = settableFlags({ 'morning-email': false });
    expect(await morning({ ...context, flags }, h.alex)).toBeNull();
    // Nor is one lost whose job was queued before: it waits until the morning e-mail is on again.
    const job = await queued(context, h.alex);
    if (!job) throw new Error('No job');
    expect(await prepareMorningEmail({ ...context, flags }, job)).toBeNull();
    expect(await morning(context, h.alex)).toMatchObject({ summaries: [{}] });
  });

  it('is tried again 5 minutes after it failed, and not a day after the plan was published', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-09T07:30');
    const first = await morning(context, h.alex);
    if (!first) throw new Error('No e-mail');
    const job = { household: h.householdId, member: h.alex };
    await morningEmailFailed(context, { ...first, ...job });
    h.clock.advance({ minutes: 4 });
    expect(await morning(context, h.alex)).toBeNull();
    h.clock.advance({ minutes: 1 });
    const again = await morning(context, h.alex);
    // Nor does the later one say that the plan is published.
    expect(again).toMatchObject({ summaries: first.summaries, notifications: [] });
    if (!again) throw new Error('No e-mail');
    await morningEmailFailed(context, { ...again, ...job });
    goTo(h, '2026-10-09T10:00');
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('comes once on the night the clocks go back, at the first end of quiet hours', async () => {
    const { h, alex, context } = await household({ published: false });
    await choose(h, alex, true, { quietEnd: '02:30' });
    goTo(h, '2026-10-24T10:00');
    await plan(h, '2026-10-26');
    // Sunday 25 October: 02:30 comes twice, first in summer time.
    h.clock.advance(h.clock.now().until(Temporal.Instant.from('2026-10-25T00:29:00Z')));
    expect(await morning(context, h.alex)).toBeNull();
    h.clock.advance({ minutes: 1 });
    expect(await morning(context, h.alex)).toMatchObject({
      // On winter's clock.
      summaries: [{ tasks: [windows, { start: Temporal.Instant.from('2026-10-26T16:00:00Z') }] }],
    });
    h.clock.advance({ hours: 1 });
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('comes as late as the clock allows on the night the clocks go forward', async () => {
    const { h, alex, context } = await household({ published: false });
    await choose(h, alex, true, { quietEnd: '02:30' });
    goTo(h, '2027-03-27T10:00');
    await plan(h, '2027-03-29');
    // Sunday 28 March: 02:30 doesn't come, and is 03:30.
    goTo(h, '2027-03-28T03:29');
    expect(await morning(context, h.alex)).toBeNull();
    goTo(h, '2027-03-28T03:30');
    expect(await morning(context, h.alex)).toMatchObject({ summaries: [{}] });
  });

  it('is each household’s own, for an account in two', async () => {
    const [ash, elm] = [await household(), await household({ published: false })];
    // Alex's account is in both, and chose it once.
    await elm.h.inIt((tx) =>
      tx.update(members).set({ accountId: ash.alex }).where(eq(members.id, elm.h.alex)),
    );
    goTo(ash.h, '2026-10-09T07:30');
    goTo(elm.h, '2026-10-09T07:30');
    expect(await morning(elm.context, elm.h.alex)).toBeNull();
    expect(await morning(ash.context, ash.h.alex)).toMatchObject({ summaries: [{}] });
    goTo(elm.h, '2026-10-09T10:00');
    await plan(elm.h);
    goTo(elm.h, '2026-10-10T07:30');
    expect(await morning(elm.context, elm.h.alex)).toMatchObject({ summaries: [{}] });
  });

  it('stops with the one-click unsubscribe, and once unticked', async () => {
    const { h, alex, context } = await household();
    goTo(h, '2026-10-09T07:30');
    const first = await morning(context, h.alex);
    expect(await unsubscribe(context, first?.unsubscribe)).toEqual({ ok: true });
    expect(await notificationPreferencesOf({ db, account: alex })).toMatchObject({
      preferences: { weekSummarySince: null },
    });
    goTo(h, '2026-10-16T12:00');
    await plan(h, '2026-10-19');
    goTo(h, '2026-10-17T07:30');
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('forgets each night that one went, once it is too late for another (ADR-0012 §2)', async () => {
    const { h, context } = await household();
    const after = async () => {
      await forgetListedReminders({ ...context, logger });
      const [row] = await h.inIt((tx) =>
        tx.select({ at: members.weekSummaryOf }).from(members).where(eq(members.id, h.alex)),
      );
      return row?.at?.toISOString() ?? null;
    };
    goTo(h, '2026-10-09T07:30');
    await morning(context, h.alex);
    // When the plan was published, never when the summary went.
    expect(await after()).toBe('2026-10-08T08:00:00.000Z');
    goTo(h, '2026-10-10T03:41');
    expect(await after()).toBeNull();

    // The clean-up visits no closed household, so closing it forgets at once.
    const closed = await household();
    goTo(closed.h, '2026-10-09T07:30');
    await morning(closed.context, closed.h.alex);
    await closed.h.inIt((tx) => closeHousehold(tx, closed.h.clock.now(), null));
    const kept = await closed.h.inIt((tx) =>
      tx.$count(
        members,
        or(isNotNull(members.weekSummaryOf), isNotNull(members.weekSummaryRetryAfter)),
      ),
    );
    expect(kept).toBe(0);
  });
});

describe('the weekly summary in a same-day e-mail (ADR-0014 §2, §5, clarifications)', () => {
  /** The same-day job of Alex's notification that this week's plan is published. */
  const jobOf = async (h: PlannedHousehold) => {
    const [told] = await h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.memberId, h.alex),
            eq(notifications.kind, 'plan.published'),
            eq(notifications.week, week),
          ),
        ),
    );
    return { household: h.householdId, notification: told?.id ?? '' };
  };
  /** The plan published on the Monday it begins, whose bins can't wait for the next morning. */
  const urgent = async () => {
    const made = await household({ published: false });
    goTo(made.h, `${week}T10:00`);
    await plan(made.h);
    return { ...made, job: await jobOf(made.h) };
  };
  const both = [{ week: days, tasks: [windows, binsOn(week)] }];

  it('goes with the e-mail that tells of the plan at once, and not again in the morning', async () => {
    const { h, context, job } = await urgent();
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ summaries: both });
    goTo(h, '2026-10-13T07:30');
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('leaves the next week’s, published the same day, to the morning', async () => {
    const { h, context, job } = await urgent();
    h.clock.advance({ hours: 1 });
    await plan(h, '2026-10-19');
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ summaries: both });
    goTo(h, '2026-10-13T07:30');
    const next = await morning(context, h.alex);
    expect(next?.summaries.map(({ week: { first } }) => first.toString())).toEqual(['2026-10-19']);
    expect(next?.notifications).toEqual([]);
    if (!next) throw new Error('No e-mail');
    // Given back, it doesn't bring back the one that went.
    await morningEmailFailed(context, { ...next, household: h.householdId, member: h.alex });
    h.clock.advance({ minutes: 5 });
    expect((await morning(context, h.alex))?.summaries).toEqual(next.summaries);
  });

  it('brings along that of a plan published before it, which the morning then doesn’t tell of', async () => {
    const { h, context } = await household({ published: false });
    // Next week's plan first, and then this week's, late.
    goTo(h, `${week}T09:00`);
    await plan(h, '2026-10-19');
    goTo(h, `${week}T10:00`);
    await plan(h);
    const email = await prepareSameDayEmail(context, await jobOf(h));
    expect(email?.summaries.map(({ week: { first } }) => first.toString())).toEqual([
      week,
      '2026-10-19',
    ]);
    goTo(h, '2026-10-13T07:30');
    expect(await morning(context, h.alex)).toBeNull();
  });

  it('doesn’t bring along that of a plan published before the member chose it', async () => {
    const { h, alex, context } = await household({ chosen: false, published: false });
    goTo(h, `${week}T08:00`);
    await plan(h, '2026-10-19');
    goTo(h, `${week}T09:00`);
    await choose(h, alex);
    await plan(h);
    const email = await prepareSameDayEmail(context, await jobOf(h));
    expect(email?.summaries).toEqual(both);
  });

  it('is given back if that fails', async () => {
    const { h, alex, context, job } = await urgent();
    const first = await prepareSameDayEmail(context, job);
    if (!first) throw new Error('No e-mail');
    await sameDayEmailFailed(context, { ...first, ...job, account: alex });
    h.clock.advance({ minutes: 5 });
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ summaries: both });
  });

  it('isn’t in it for a member who didn’t choose it', async () => {
    const { h, alex, context, job } = await urgent();
    await choose(h, alex, false);
    expect(await prepareSameDayEmail(context, job)).toMatchObject({ summaries: [] });
  });
});
