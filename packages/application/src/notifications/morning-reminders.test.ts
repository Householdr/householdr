import {
  assignments,
  households,
  jobQueue,
  members,
  notificationPreferences,
  occurrences,
  plans,
  tasks,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { testDatabase } from '@householdr/db/testing';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import { recordingLogger, settableFlags } from '../testing';
import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type MorningEmailContext,
  type PreparedEmail,
} from './morning-email';
import { queueDueReminders } from './reminders';

// The day's reminders in a member's morning e-mail (ADR-0014 §5, clarification), on a real database
// (TEST-11). Invented households (TEST-8). Times are Brussels', two hours ahead of UTC.

let db: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, close } = await testDatabase());
  queue = await jobQueue(db).start();
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const week = '2026-10-12';
const released = { 'morning-email': true, 'push-notifications': true, reminders: true };

/** A task at set times from Monday 12 October 2026 on, `toDay` days after it opens. */
const fixed = (
  name: string,
  fromTime: string,
  toTime: string,
  { frequency = 'daily', toDay = 0 } = {},
) => ({
  name,
  duration: 30,
  frequency,
  start: week,
  onMiss: 'lapse',
  when: 'set',
  fromDay: 0,
  fromTime,
  toDay,
  toTime,
});
const cook = fixed('Cook', '17:00', '19:00');
/** From Monday 18:00 to Wednesday 12:00. */
const paint = fixed('Paint', '18:00', '12:00', { frequency: 'weekly', toDay: 2 });
const cookOn = (day: string) => ({
  name: 'Cook',
  start: local(`${day}T17:00`),
  end: local(`${day}T19:00`),
});
const painting = {
  name: 'Paint',
  start: local('2026-10-12T18:00'),
  end: local('2026-10-14T12:00'),
};

/**
 * Ash Lane, with `given` tasks at set times and dishes any time, all Robin's, its head: Alex has a
 * share of 0. Its week of 12 October is published on Thursday 8 October, 10:00. Neither has push.
 */
const household = async (given = [cook]) => {
  const h = await plannedHousehold(db);
  for (const task of given) {
    const added = await addTask(h.head, task);
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
  }
  await h.task('Dishes', 20, 'daily', week);
  await h.share(h.alex, 0);
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  const context: MorningEmailContext = {
    db,
    clock: h.clock,
    flags: settableFlags(released),
    pushOffered: true,
  };
  return { h, context };
};

const goTo = (h: PlannedHousehold, time: string) => {
  h.clock.advance(h.clock.now().until(local(time)));
};

/** The e-mails that the tick's jobs make now, by member. */
const emails = async (h: PlannedHousehold, context: MorningEmailContext) => {
  await queueDueEmails({ ...context, queue });
  const jobs = await queue.fetch<Jobs['morning-email']>('morning-email', { batchSize: 100 });
  const made = new Map<string, PreparedEmail>();
  for (const { id, data } of jobs) {
    await queue.complete('morning-email', id);
    if (data.household !== h.householdId) continue;
    const email = await prepareMorningEmail(context, data);
    if (email) made.set(data.member, email);
  }
  return made;
};

/** The one to `member`, or null if there is none. */
const emailTo = async (h: PlannedHousehold, context: MorningEmailContext, member = h.robin) =>
  (await emails(h, context)).get(member) ?? null;

/** Takes Friday's e-mail, with the plan published, and goes to Monday's, at 07:30. */
const toMonday = async (h: PlannedHousehold, context: MorningEmailContext) => {
  goTo(h, '2026-10-09T07:30');
  await emailTo(h, context);
  goTo(h, '2026-10-12T07:30');
};

const accountOf = async (h: PlannedHousehold, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx.select({ account: members.accountId }).from(members).where(eq(members.id, member)),
  );
  if (!row?.account) throw new Error('No account');
  return row.account;
};

const choose = async (h: PlannedHousehold, channel: 'app' | 'email' | 'push-and-email') => {
  await db.insert(notificationPreferences).values({
    accountId: await accountOf(h, h.robin),
    channels: { reminders: channel },
    quietStart: '21:30',
    quietEnd: '07:30',
    emailFallback: false,
    version: 1,
  });
};

/** Gives `task` of `day` to `member` as its plan has it, telling nobody. */
const giveTo = (h: PlannedHousehold, task: string, day: string, member: string) =>
  h.inIt(async (tx) => {
    const [row] = await tx
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(plans, eq(plans.id, assignments.planId))
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(and(eq(tasks.name, task), eq(occurrences.date, day)))
      .orderBy(asc(plans.weekStart));
    if (!row) throw new Error(`No ${task}`);
    await tx.update(assignments).set({ memberId: member }).where(eq(assignments.id, row.id));
  });

describe('the day’s reminders in the morning e-mail (ADR-0014 §5, clarification)', () => {
  it('lists each fixed task whose first reminder is due before the next e-mail, once', async () => {
    // Bins are due at 21:29 the evening before they open at 05:00.
    const { h, context } = await household([cook, fixed('Bins', '05:00', '06:00')]);
    await toMonday(h, context);
    const email = await emailTo(h, context);
    expect(email).toMatchObject({
      timeZone: 'Europe/Brussels',
      day: Temporal.PlainDate.from(week),
      reminders: [
        cookOn('2026-10-12'),
        {
          name: 'Bins',
          start: local('2026-10-13T05:00'),
          end: local('2026-10-13T06:00'),
        },
      ],
      notifications: [],
    });
    // Once that morning, and nothing more until the next, which has its own.
    const job = { household: h.householdId, member: h.robin };
    expect(await prepareMorningEmail(context, job)).toBeNull();
    goTo(h, '2026-10-12T17:00');
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-13T07:29');
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-13T07:30');
    expect((await emailTo(h, context))?.reminders.map(({ name, start }) => [name, start])).toEqual([
      ['Cook', local('2026-10-13T17:00')],
      ['Bins', local('2026-10-14T05:00')],
    ]);
  });

  it('lists one open for days only once', async () => {
    const { h, context } = await household([paint]);
    await toMonday(h, context);
    expect((await emailTo(h, context))?.reminders).toEqual([painting]);
    for (const day of ['2026-10-13', '2026-10-14']) {
      goTo(h, `${day}T07:30`);
      expect(await emailTo(h, context)).toBeNull();
    }
  });

  it('starts with the next morning, never in the middle of a day', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-09T07:30');
    await emails(h, { ...context, flags: settableFlags({ 'morning-email': true }) });
    // Reminders are turned on on Monday at noon.
    goTo(h, '2026-10-12T12:00');
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-12T16:00');
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-13T07:30');
    expect((await emailTo(h, context))?.reminders).toEqual([cookOn('2026-10-13')]);
  });

  it('says none of the day’s reminders again as a past notification', async () => {
    const { h, context } = await household([paint]);
    await toMonday(h, context);
    expect(await emailTo(h, context)).not.toBeNull();
    goTo(h, '2026-10-12T18:00');
    await queueDueReminders({ ...context, queue, logger: recordingLogger() });
    goTo(h, '2026-10-13T07:30');
    expect(await emailTo(h, context)).toBeNull();
  });

  it('leaves out one done, given to someone else, or while the household is away', async () => {
    const done = await household([cook, paint]);
    await toMonday(done.h, done.context);
    const [row] = await done.h.inIt((tx) =>
      tx
        .select({ occurrence: occurrences.id })
        .from(occurrences)
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(and(eq(tasks.name, 'Cook'), eq(occurrences.date, week))),
    );
    expect(await completeOccurrence(done.h.head, row)).toMatchObject({ ok: true });
    expect((await emailTo(done.h, done.context))?.reminders).toEqual([painting]);

    const moved = await household([cook, paint]);
    await toMonday(moved.h, moved.context);
    await giveTo(moved.h, 'Cook', week, moved.h.alex);
    const made = await emails(moved.h, moved.context);
    expect(made.get(moved.h.robin)?.reminders).toEqual([painting]);
    expect(made.get(moved.h.alex)?.reminders).toEqual([cookOn(week)]);

    const away = await household();
    await toMonday(away.h, away.context);
    await away.h.away(week, week);
    expect(await emailTo(away.h, away.context)).toBeNull();
  });

  it('is for a member who gets reminders by e-mail, or by the fallback, as it is made', async () => {
    for (const [channel, listed] of [
      ['app', false],
      ['email', true],
      ['push-and-email', true],
    ] as const) {
      const { h, context } = await household();
      await toMonday(h, context);
      await choose(h, channel);
      expect((await emailTo(h, context))?.reminders ?? []).toHaveLength(listed ? 1 : 0);
    }
  });

  it('is never for a child (ADR-0014 §3)', async () => {
    const { h, context } = await household();
    await toMonday(h, context);
    await giveTo(h, 'Cook', week, h.alex);
    await h.inIt((tx) =>
      tx
        .update(members)
        .set({ role: 'child', birthDate: '2016-01-01' })
        .where(eq(members.id, h.alex)),
    );
    expect(await emailTo(h, context, h.alex)).toBeNull();
  });

  it('lists work a leave moved as any other the next morning, with no e-mail before', async () => {
    const { h, context } = await household([paint]);
    await giveTo(h, 'Paint', week, h.alex);
    await toMonday(h, context);
    expect(await emailTo(h, context, h.alex)).toMatchObject({ reminders: [painting] });
    goTo(h, '2026-10-12T19:00');
    expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
    h.clock.advance({ minutes: 10 });
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-13T07:30');
    expect(await emailTo(h, context)).toMatchObject({ reminders: [painting], notifications: [] });
  });

  it('comes in one e-mail with the notifications since the last one', async () => {
    const { h, context } = await household();
    const flags = settableFlags({ ...released, 'plan-change-notifications': true });
    const all = { ...context, flags };
    goTo(h, '2026-10-11T20:00');
    await emails(h, all);
    const [dishes] = await h.inIt((tx) =>
      tx
        .select({ assignment: assignments.id, version: assignments.version })
        .from(assignments)
        .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
        .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
        .where(eq(tasks.name, 'Dishes')),
    );
    expect(await moveAssignment(h.head, { ...dishes, member: h.alex })).toEqual({ ok: true });
    await giveTo(h, 'Cook', week, h.alex);
    goTo(h, '2026-10-12T07:30');
    expect(await emailTo(h, all, h.alex)).toMatchObject({
      reminders: [cookOn(week)],
      notifications: [{ kind: 'plan.changed' }],
    });
  });

  it('gives back what a failed e-mail listed, for one 5 minutes on (§7)', async () => {
    const { h, context } = await household();
    await toMonday(h, context);
    const email = await emailTo(h, context);
    if (!email) throw new Error('No e-mail');
    const job = { household: h.householdId, member: h.robin };
    await morningEmailFailed(context, { ...job, taken: email.taken, listed: email.listed });
    h.clock.advance({ minutes: 4 });
    expect(await emails(h, context)).toEqual(new Map());
    h.clock.advance({ minutes: 1 });
    expect((await emailTo(h, context))?.reminders).toEqual([cookOn(week)]);
  });

  it('lists nothing while reminders or the e-mail aren’t released, or once closed (CODE-20)', async () => {
    for (const flags of [
      { ...released, reminders: false },
      { ...released, 'morning-email': false },
    ]) {
      const { h, context } = await household();
      await toMonday(h, context);
      const off = { ...context, flags: settableFlags(flags) };
      expect(await emails(h, off)).toEqual(new Map());
      const job = { household: h.householdId, member: h.robin };
      expect(await prepareMorningEmail(off, job)).toBeNull();
    }
    const { h, context } = await household();
    await toMonday(h, context);
    await h.inIt((tx) => tx.update(households).set({ closedAt: new Date() }));
    expect(await emails(h, context)).toEqual(new Map());
  });
});
