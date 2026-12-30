import {
  assignments,
  households,
  members,
  notificationPreferences,
  notifications,
  occurrences,
  plans,
  tasks,
  type Database,
  type JobQueue,
  type Jobs,
} from '@householdr/db';
import { startTestQueue, testDatabase } from '@householdr/db/testing';
import { and, asc, desc, eq, isNotNull, ne, or } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { reportUnavailable } from '../availability/unavailability';
import { completeOccurrence } from '../completions/complete-occurrence';
import { leaveHousehold } from '../households/leave';
import { changeHouseholdSettings } from '../households/settings';
import { draftPlan } from '../plans/draft-plan';
import { moveAssignment } from '../plans/move-assignment';
import { publishPlan } from '../plans/publish-plan';
import { answerSwap, proposeSwap } from '../plans/swaps';
import { closeHouseholds, plannedHousehold, type PlannedHousehold } from '../plans/testing';
import { addTask } from '../tasks/add-task';
import type { Logger } from '../ports';
import { recordingLogger, settableFlags } from '../testing';
import {
  morningEmailFailed,
  prepareMorningEmail,
  queueDueEmails,
  type MorningEmailContext,
  type PreparedEmail,
} from './morning-email';
import { queueDueReminders } from './reminders';
import { prepareSameDayEmail } from './same-day-email';
import { forgetListedReminders } from './expired';

// The day's reminders in a member's morning e-mail (ADR-0014 §5, clarification), on a real database
// (TEST-11). Invented households (TEST-8). Times are Brussels', two hours ahead of UTC.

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

const local = (text: string) =>
  Temporal.PlainDateTime.from(text).toZonedDateTime('Europe/Brussels').toInstant();
const week = '2026-10-12';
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
  opened.push(h);
  for (const task of given) {
    const added = await addTask(h.head, task);
    if (!added.ok) throw new Error(`Not added: ${added.error}`);
  }
  await h.task('Dishes', 20, 'daily', week);
  await h.share(h.alex, 0);
  await draftPlan(h.scheduler, { week });
  await publishPlan(h.scheduler, { week });
  const context = {
    db,
    clock: h.clock,
    flags: settableFlags(),
    pushOffered: true,
    logger: recordingLogger(),
  };
  return { h, context };
};

type ListContext = MorningEmailContext & { logger: Logger };

const goTo = (h: PlannedHousehold, time: string) => {
  h.clock.advance(h.clock.now().until(local(time)));
};

/** The e-mails that the tick's jobs make now, by member. */
const emails = async (h: PlannedHousehold, context: ListContext) => {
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
const emailTo = async (h: PlannedHousehold, context: ListContext, member = h.robin) =>
  (await emails(h, context)).get(member) ?? null;

/** Takes Friday's e-mail, with the plan published, and goes to Monday's, at 07:30. */
const toMonday = async (h: PlannedHousehold, context: ListContext) => {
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

/**
 * Robin, the head, gives `task`'s only occurrence to `member`, who is told unless they are Robin.
 * Nothing if they have it already.
 */
const move = async (h: PlannedHousehold, task: string, member: string) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({
        assignment: assignments.id,
        version: assignments.version,
        holder: assignments.memberId,
      })
      .from(assignments)
      .innerJoin(occurrences, eq(occurrences.id, assignments.occurrenceId))
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(eq(tasks.name, task)),
  );
  if (!row) throw new Error(`No ${task}`);
  const { holder, ...seen } = row;
  if (holder === member) return;
  expect(await moveAssignment(h.head, { ...seen, member })).toEqual({ ok: true });
};

/** Robin says Monday's cooking is done. */
const cookedMonday = async (h: PlannedHousehold) => {
  const [row] = await h.inIt((tx) =>
    tx
      .select({ occurrence: occurrences.id })
      .from(occurrences)
      .innerJoin(tasks, eq(tasks.id, occurrences.taskId))
      .where(and(eq(tasks.name, 'Cook'), eq(occurrences.date, week))),
  );
  expect(await completeOccurrence(h.head, row)).toMatchObject({ ok: true });
};

describe('the day’s reminders in the morning e-mail (ADR-0014 §5, clarification)', () => {
  it('names a task that follows its template by it, for the worker to say (ADR-0016 §6)', async () => {
    const { h, context } = await household();
    await h.inIt((tx) =>
      tx.update(tasks).set({ name: null, template: 'cook-dinner' }).where(eq(tasks.name, 'Cook')),
    );
    await toMonday(h, context);
    const { start, end } = cookOn('2026-10-12');
    expect((await emailTo(h, context))?.reminders).toContainEqual({
      template: 'cook-dinner',
      start,
      end,
    });
  });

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
    const off = { ...context, flags: settableFlags({ reminders: false }) };
    await emails(h, off);
    goTo(h, '2026-10-12T07:30');
    expect(await emails(h, off)).toEqual(new Map());
    // Reminders are switched on on Monday at noon.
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
    await queueDueReminders({ ...context, queue });
    goTo(h, '2026-10-13T07:30');
    expect(await emailTo(h, context)).toBeNull();
  });

  it('leaves out one done, given to someone else, or while the household is away', async () => {
    const done = await household([cook, paint]);
    await toMonday(done.h, done.context);
    await cookedMonday(done.h);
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

  it('leaves out what is due while its member can’t, and lists it once they can again', async () => {
    const { h, context } = await household([cook, paint]);
    await toMonday(h, context);
    // Nobody else can do Robin's tasks, so they stay Robin's.
    expect(await reportUnavailable(h.head, { member: h.robin, lastDay: week })).toEqual({
      ok: true,
    });
    expect(await emailTo(h, context)).toBeNull();
    goTo(h, '2026-10-13T07:30');
    expect((await emailTo(h, context))?.reminders).toEqual([painting, cookOn('2026-10-13')]);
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

  /** Alex leaves, so whatever was theirs goes to Robin, who is told nothing. */
  const alexLeaves = async (h: PlannedHousehold) => {
    expect(await leaveHousehold(h.adult, { shownAs: 'former member' })).toEqual({ ok: true });
  };

  it.each([
    // In the night before the e-mail, also when that comes late.
    ['2026-10-12T00:10', '2026-10-12T07:30'],
    ['2026-10-12T00:10', '2026-10-12T15:00'],
    ['2026-10-12T14:00', '2026-10-12T15:00'],
  ])(
    'leaves out work that changes hands without notice at %s from the e-mail at %s, that day only (§2)',
    async (left, comes) => {
      const { h, context } = await household([paint]);
      await giveTo(h, 'Paint', week, h.alex);
      goTo(h, '2026-10-09T07:30');
      await emails(h, context);
      goTo(h, left);
      await alexLeaves(h);
      goTo(h, comes);
      expect(await emailTo(h, context)).toBeNull();
      goTo(h, '2026-10-13T07:30');
      expect((await emailTo(h, context))?.reminders).toEqual([painting]);
      goTo(h, '2026-10-14T07:30');
      expect(await emailTo(h, context)).toBeNull();
    },
  );

  it('lists work that came back without notice the next day, unless theirs had it that day', async () => {
    for (const [left, again] of [
      // Robin's e-mail of Monday listed it, and Tuesday's hasn't come yet.
      ['2026-10-13T06:00', '2026-10-14T07:30'],
      ['2026-10-12T12:00', null],
    ] as const) {
      const { h, context } = await household([paint]);
      await toMonday(h, context);
      expect((await emailTo(h, context))?.reminders).toEqual([painting]);
      goTo(h, '2026-10-12T10:00');
      await move(h, 'Paint', h.alex);
      goTo(h, left);
      await alexLeaves(h);
      for (const day of ['2026-10-13T07:30', '2026-10-14T07:30']) {
        goTo(h, day);
        expect((await emailTo(h, context))?.reminders ?? []).toEqual(
          day === again ? [painting] : [],
        );
      }
    }
  });

  it('lists work a head moves on after that as any other, the same day', async () => {
    const { h, context } = await household([paint]);
    const [sam] = await h.inIt((tx) =>
      tx
        .insert(members)
        .values({
          householdId: h.householdId,
          name: 'Sam',
          role: 'adult',
          joinedAt: new Date('2026-10-01T00:00:00Z'),
        })
        .returning({ id: members.id }),
    );
    if (!sam) throw new Error('No member');
    await giveTo(h, 'Paint', week, h.alex);
    goTo(h, '2026-10-09T07:30');
    await emails(h, context);
    goTo(h, '2026-10-12T00:10');
    await alexLeaves(h);
    await move(h, 'Paint', sam.id);
    await move(h, 'Paint', h.robin);
    goTo(h, '2026-10-12T07:30');
    expect((await emailTo(h, context))?.reminders).toEqual([painting]);
  });

  it('lists work a swap moves on after that as any other, the same day', async () => {
    const { h, context } = await household([paint]);
    await giveTo(h, 'Paint', week, h.alex);
    goTo(h, '2026-10-09T07:30');
    await emails(h, context);
    goTo(h, '2026-10-12T00:10');
    const [paints] = await h.inIt((tx) =>
      tx
        .update(assignments)
        .set({ unlistedOn: week })
        .where(eq(assignments.memberId, h.alex))
        .returning({ id: assignments.id }),
    );
    const proposed = await proposeSwap(h.adult, {
      from: h.alex,
      give: paints?.id,
      to: h.robin,
    });
    if (!proposed.ok) throw new Error(`Not proposed: ${proposed.error}`);
    expect(await answerSwap(h.head, { swap: proposed.swapId, accept: true })).toEqual({ ok: true });
    goTo(h, '2026-10-12T07:30');
    expect((await emailTo(h, context))?.reminders).toEqual([painting]);
  });

  it('counts one taken away as new once a later e-mail came without it', async () => {
    const lost = async () => {
      const { h, context } = await household([paint]);
      // Robin gets reminders in the app alone, so no e-mail lists it for them meanwhile.
      await choose(h, 'app');
      await giveTo(h, 'Paint', week, h.alex);
      await toMonday(h, context);
      expect((await emailTo(h, context, h.alex))?.reminders).toEqual([painting]);
      goTo(h, '2026-10-12T10:00');
      await move(h, 'Paint', h.robin);
      goTo(h, '2026-10-13T07:30');
      expect((await emailTo(h, context, h.alex))?.reminders).toEqual([]);
      goTo(h, '2026-10-13T10:00');
      await move(h, 'Paint', h.alex);
      return { h, context };
    };
    // At once, as the plan change's own e-mail.
    const now = await lost();
    now.h.clock.advance({ minutes: 5 });
    const [change] = await now.h.inIt((tx) =>
      tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.memberId, now.h.alex), eq(notifications.kind, 'plan.changed')))
        .orderBy(desc(notifications.at))
        .limit(1),
    );
    if (!change) throw new Error('No notification');
    const job = { household: now.h.householdId, notification: change.id };
    expect((await prepareSameDayEmail(now.context, job))?.tasks).toEqual([painting]);
    // And in the next list.
    const next = await lost();
    goTo(next.h, '2026-10-14T07:30');
    expect((await emailTo(next.h, next.context, next.h.alex))?.reminders).toEqual([painting]);
  });

  it('forgets who had one listed once its window closed or they left (ADR-0012 §1)', async () => {
    const listedFor = (h: PlannedHousehold) =>
      h.inIt((tx) =>
        tx
          .select({ members: occurrences.listedTo })
          .from(occurrences)
          .where(
            or(
              ne(occurrences.listedTo, []),
              isNotNull(occurrences.listedFor),
              ne(occurrences.settledFor, {}),
            ),
          ),
      );
    const closed = await household();
    await toMonday(closed.h, closed.context);
    await emails(closed.h, closed.context);
    goTo(closed.h, '2026-10-12T18:59');
    await forgetListedReminders(closed.context);
    expect(await listedFor(closed.h)).toEqual([{ members: [closed.h.robin] }]);
    goTo(closed.h, '2026-10-12T19:00');
    await forgetListedReminders(closed.context);
    expect(await listedFor(closed.h)).toEqual([]);
    // Nor for whom a reminder was decided, when several get it (§2, clarification).
    const alexHad = { settledFor: { start: [closed.h.alex] } };
    await closed.h.inIt((tx) => tx.update(occurrences).set(alexHad));
    goTo(closed.h, '2026-10-19T00:00');
    await forgetListedReminders(closed.context);
    expect(await listedFor(closed.h)).toEqual([]);

    const { h, context } = await household([cook, paint]);
    await giveTo(h, 'Cook', week, h.alex);
    await giveTo(h, 'Paint', week, h.alex);
    await toMonday(h, context);
    await emails(h, context);
    expect(await listedFor(h)).toEqual([{ members: [h.alex] }, { members: [h.alex] }]);
    // Alex's cooking is done, so only the painting goes to Robin.
    await cookedMonday(h);
    await alexLeaves(h);
    expect(await listedFor(h)).toEqual([]);
    const [alex] = await h.inIt((tx) =>
      tx.select({ after: members.remindersEmailAfter }).from(members).where(eq(members.id, h.alex)),
    );
    expect(alex).toEqual({ after: null });
    // The day it was left out is forgotten once it is over.
    const leftOut = () =>
      h.inIt((tx) =>
        tx
          .select({ on: assignments.unlistedOn })
          .from(assignments)
          .where(isNotNull(assignments.unlistedOn)),
      );
    await forgetListedReminders(context);
    expect(await leftOut()).toEqual([{ on: week }]);
    goTo(h, '2026-10-13T00:00');
    await forgetListedReminders(context);
    expect(await leftOut()).toEqual([]);
    // Released all along, so the next list stays planned.
    const planned = await h.inIt((tx) =>
      tx
        .select({ after: members.remindersEmailAfter })
        .from(members)
        .where(eq(members.id, h.robin)),
    );
    expect(planned).toEqual([{ after: new Date('2026-10-12T22:00:00Z') }]);

    // The clean-up visits no closed household, so closing it forgets at once.
    await h.inIt((tx) => tx.update(assignments).set({ unlistedOn: '2026-10-13' }));
    await h.inIt((tx) => tx.update(occurrences).set({ listedTo: [h.robin] }));
    expect(
      await leaveHousehold(h.head, { shownAs: 'former member', expected: 'closes' }),
    ).toMatchObject({
      closed: true,
    });
    expect(await leftOut()).toEqual([]);
    expect(await listedFor(h)).toEqual([]);
  });

  it('leaves out work that changed hands without notice in a list that is late too', async () => {
    // Off and on again before the clean-up, so Tuesday's comes at noon.
    const { h, context } = await household([paint]);
    await giveTo(h, 'Paint', week, h.alex);
    await toMonday(h, context);
    await emails(h, context);
    goTo(h, '2026-10-13T00:10');
    await alexLeaves(h);
    goTo(h, '2026-10-13T12:00');
    expect(await emails(h, context)).toEqual(new Map());
    goTo(h, '2026-10-14T07:30');
    expect((await emailTo(h, context))?.reminders).toEqual([painting]);
  });

  it('starts again with the next morning when reminders were off meanwhile', async () => {
    for (const off of [{ reminders: false }, { 'morning-email': false }]) {
      const { h, context } = await household();
      await toMonday(h, context);
      await emails(h, context);
      // The nightly clean-up, at 03:41 UTC.
      goTo(h, '2026-10-13T05:41');
      await forgetListedReminders({ ...context, flags: settableFlags(off) });
      goTo(h, '2026-10-13T07:30');
      expect(await emails(h, { ...context, flags: settableFlags(off) })).toEqual(new Map());
      goTo(h, '2026-10-13T12:00');
      expect(await emails(h, context)).toEqual(new Map());
      goTo(h, '2026-10-14T07:30');
      expect((await emailTo(h, context))?.reminders).toEqual([cookOn('2026-10-14')]);
    }
  });

  it('comes once that day when the household moves to a time zone further west', async () => {
    // Tuesday's, from 08:00 to 09:00, is from 06:00 in the Azores, so due there on Monday evening.
    const { h, context } = await household([cook, fixed('Water', '08:00', '09:00')]);
    await toMonday(h, context);
    expect((await emailTo(h, context))?.reminders).toHaveLength(2);
    goTo(h, '2026-10-12T10:00');
    const [{ version } = { version: 0 }] = await h.inIt((tx) =>
      tx.select({ version: households.version }).from(households),
    );
    const west = { name: 'Ash Lane', country: 'PT', timeZone: 'Atlantic/Azores', language: 'en' };
    expect(await changeHouseholdSettings(h.head, { ...west, version })).toEqual({ ok: true });
    // 09:30 and 22:30 on Monday there.
    for (const time of ['2026-10-12T11:30', '2026-10-13T00:30']) {
      goTo(h, time);
      expect(await emails(h, context)).toEqual(new Map());
    }
    // 07:30 on Tuesday there.
    goTo(h, '2026-10-13T09:30');
    expect((await emailTo(h, context))?.reminders).toContainEqual(cookOn('2026-10-13'));
  });

  it('comes in one e-mail with the notifications since the last one', async () => {
    const { h, context } = await household();
    goTo(h, '2026-10-11T20:00');
    await emails(h, context);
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
    expect(await emailTo(h, context, h.alex)).toMatchObject({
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
    await morningEmailFailed(context, { ...email, ...job });
    h.clock.advance({ minutes: 4 });
    expect(await emails(h, context)).toEqual(new Map());
    h.clock.advance({ minutes: 1 });
    expect((await emailTo(h, context))?.reminders).toEqual([cookOn(week)]);
  });

  it('lists nothing while reminders or the e-mail are switched off, or once closed', async () => {
    for (const flags of [{ reminders: false }, { 'morning-email': false }]) {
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
