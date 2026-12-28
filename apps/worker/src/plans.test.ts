import {
  addAbsence,
  addTask,
  completeOccurrence,
  createHousehold,
  draftPlan,
  householdBalances,
  publishPlan,
  viewPlan,
  type Database,
  type Jobs,
} from '@householdr/application';
import { recordingMailer, settableClock, settableFlags } from '@householdr/application/testing';
import {
  createTestAccount,
  setTestTimeZone,
  startTestHousehold,
  testSignInContext,
} from '@householdr/auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { workQueues, type WorkerContext } from './index';
import { closeScheduledOccurrences, draftScheduledPlan, settleScheduledWeek } from './plans';

// The plans' jobs, from the tick to a published plan (ADR-0006 §2, ADR-0008 §10), on a real
// database and queue (TEST-11), behind the plans' flag (CODE-20).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** A household past setup from the week of Monday 12 October 2026, and its head's context. */
const started = async (db: Database, clock: WorkerContext['clock']) => {
  const account = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const created = await createHousehold(
    {
      db,
      actor: { account, twoFactor: true },
      account: { id: account, managed: false, guardians: [] },
    },
    {
      name: 'Ash Lane',
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!created.ok) throw new Error('No household');
  await startTestHousehold(db, created.householdId, '2026-10-12');
  const head = { id: created.memberId, role: 'head' as const, hasAccount: true, twoFactor: true };
  return {
    householdId: created.householdId,
    head: { db, clock, householdId: created.householdId, member: head },
  };
};

/** The status of next week's plan, as its head sees it. */
const nextWeek = async (head: Parameters<typeof viewPlan>[0]) => {
  const result = await viewPlan(head);
  return result.ok ? (result.nextWeek?.status ?? null) : result.error;
};

// Saturday 10 October 2026, 00:00 in Brussels: the draft time of the week of 12 October.
const draftTime = '2026-10-09T22:00:00Z';

describe('the plans’ jobs (ADR-0006 §2, ADR-0008 §10)', () => {
  it('draft and then publish the next week, from the tick, once each time has come', async () => {
    const clock = settableClock(Temporal.Instant.from(draftTime));
    const context: WorkerContext = {
      ...test.context,
      clock,
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
      flags: settableFlags(),
    };
    const { head } = await started(context.db, clock);
    const queue = await workQueues(context);
    // The worker runs each tick, then the step it queues, as soon as they are queued: draining
    // doesn't wait out its polls, two seconds apart, and ends once both queues are empty. A tick
    // already running, as cron sends one every minute, ends first: it may have read the time before
    // the clock moved on, and the queue would drop this one while it runs.
    const tick = async (step: 'plan-draft' | 'plan-publish') => {
      await queue.drain('plan-tick');
      await queue.send('plan-tick', {});
      await queue.drain('plan-tick');
      await queue.drain(step);
    };
    try {
      await tick('plan-draft');
      expect(await nextWeek(head)).toBe('draft');
      // Sunday 11 October, 12:00 in Brussels.
      clock.advance({ hours: 36 });
      await tick('plan-publish');
      expect(await nextWeek(head)).toBe('published');
    } finally {
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it('come for the other households when one fails, and the tick’s job is marked as failed (CODE-3)', async () => {
    const clock = settableClock(Temporal.Instant.from(draftTime));
    const { db } = test.context;
    const [one, two, three] = [
      await started(db, clock),
      await started(db, clock),
      await started(db, clock),
    ];
    // Whichever comes first, one that fails comes before another.
    const zone = async (timeZone: string) => {
      for (const { householdId } of [one, two]) await setTestTimeZone(db, householdId, timeZone);
    };
    await zone('No/Such_Zone');
    const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const queue = await workQueues({
      ...test.context,
      clock,
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
      // The reminders of the same tick would fail for the same households, and say so instead.
      flags: settableFlags({ reminders: false }),
    });
    try {
      await queue.drain('plan-tick');
      await queue.send('plan-tick', {});
      await queue.drain('plan-tick');
      await queue.drain('plan-draft');
      expect(await nextWeek(three.head)).toBe('draft');
      const failed = (await queue.findJobs('plan-tick')).filter(({ state }) => state === 'failed');
      // The job keeps no more than that it failed; the log says how many households did.
      expect(failed.map(({ output }) => output)).toContainEqual({ name: 'JobFailed' });
      expect(written.mock.calls.map(([line]) => String(line))).toContainEqual(
        expect.stringMatching(/"message":"plan-steps\.failed: 2 of .*"event":"job\.failed"/),
      );
    } finally {
      written.mockRestore();
      await zone('Europe/Brussels');
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it('draft by the flags as they are: a daily task’s days are its own (ADR-0038, CODE-20)', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const { householdId, head } = await started(test.context.db, clock);
    const dinner = { name: 'Dinner', duration: 30, frequency: 'daily', onMiss: 'lapse' };
    await addTask(head, { ...dinner, start: '2026-10-12' });
    const wednesday = { firstDay: '2026-10-14', lastDay: '2026-10-14' };
    expect(await addAbsence(head, { member: head.member.id, ...wednesday })).toMatchObject({
      ok: true,
    });
    const flags = settableFlags({ 'tasks-own-days': true });
    const job = { household: householdId, week: '2026-10-12' };
    await draftScheduledPlan({ ...test.context, clock, flags }, job);
    const shown = await viewPlan(head);
    const left = (shown.ok && shown.nextWeek?.unassigned) || [];
    expect(left.map(({ date }) => date.toString())).toEqual(['2026-10-14']);
  });

  it('close what a week no longer carries over, once it begins', async () => {
    // Vacuuming on Wednesdays from 14 October: week 2's replaces week 1's.
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const { householdId, head } = await started(test.context.db, clock);
    await addTask(head, {
      name: 'Vacuum',
      duration: 30,
      frequency: 'weekly',
      start: '2026-10-14',
      onMiss: 'roll over',
    });
    const scheduler = { db: head.db, clock, householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    const shown = await viewPlan(head);
    const [vacuum] = (shown.ok && shown.nextWeek?.members.flatMap((m) => m.assignments)) || [];
    if (!vacuum) throw new Error('No vacuuming planned');
    clock.advance({ hours: 9 * 24 });
    await draftPlan(scheduler, { week: '2026-10-19' });
    // Monday 19 October in Brussels: week 2 has begun.
    clock.advance({ hours: 2 * 24 });
    const job = { household: householdId, week: '2026-10-19' };
    const complete = () => completeOccurrence(head, { occurrence: vacuum.occurrence });
    // Still open, though no plan of this week has it.
    expect(await complete()).toEqual({ ok: false, error: 'not-this-week' });
    await closeScheduledOccurrences({ ...test.context, clock }, job);
    expect(await complete()).toEqual({ ok: false, error: 'closed' });
  });

  it('settle a week from the tick once it is over', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const context: WorkerContext = {
      ...test.context,
      clock,
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
      flags: settableFlags(),
    };
    const { householdId, head } = await started(context.db, clock);
    const scheduler = { db: head.db, clock, householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    // Monday 19 October in Brussels: week 1 is over.
    clock.advance({ hours: 11 * 24 });
    const queue = await workQueues(context);
    const settledWeeks = async () => {
      const result = await householdBalances(head);
      return result.ok
        ? result.members.flatMap((m) =>
            m.history.flatMap((w) => (w.kind === 'settlement' ? [w.start.toString()] : [])),
          )
        : [];
    };
    // The worker runs the tick, then every settlement it queues, other tests' households' included,
    // each as soon as it is queued: draining doesn't wait out the worker's polls, two seconds apart,
    // so this household's settlement isn't held up behind theirs (TEST-2).
    try {
      await queue.send('plan-tick', {});
      await queue.drain('plan-tick');
      const queued = await queue.findJobs<Jobs['plan-settle']>('plan-settle', {
        data: { household: householdId },
      });
      expect(queued.map((job) => job.data)).toEqual([
        { household: householdId, week: '2026-10-12' },
      ]);
      await queue.drain('plan-settle');
      expect(await settledWeeks()).toEqual(['2026-10-12']);
    } finally {
      await queue.stop({ graceful: false });
    }
  }, 30_000);

  it('settle a week once it is over', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const { householdId, head } = await started(test.context.db, clock);
    await addTask(head, {
      name: 'Vacuum',
      duration: 30,
      frequency: 'weekly',
      start: '2026-10-14',
      onMiss: 'roll over',
    });
    const scheduler = { db: head.db, clock, householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    // Monday 19 October in Brussels: week 1 is over, and nobody vacuumed.
    clock.advance({ hours: 11 * 24 });
    const job = { household: householdId, week: '2026-10-12' };
    const balance = async () => {
      const result = await householdBalances(head);
      return result.ok ? result.members.map((m) => [m.balance, m.history.length]) : result.error;
    };
    expect(await balance()).toEqual([[0, 0]]);
    await settleScheduledWeek({ ...test.context, clock, flags: settableFlags() }, job);
    expect(await balance()).toEqual([[-30, 1]]);
  });

  it('settle a week by what was done with the flag on (ADR-0040 §2)', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z'));
    const { householdId, head } = await started(test.context.db, clock);
    await addTask(head, {
      name: 'Vacuum',
      duration: 30,
      frequency: 'weekly',
      start: '2026-10-14',
      onMiss: 'roll over',
    });
    const scheduler = { db: head.db, clock, householdId, member: 'scheduler' as const };
    await draftPlan(scheduler, { week: '2026-10-12' });
    await publishPlan(scheduler, { week: '2026-10-12' });
    clock.advance({ hours: 11 * 24 });
    const flags = settableFlags({ 'owed-by-done': true });
    const job = { household: householdId, week: '2026-10-12' };
    await settleScheduledWeek({ ...test.context, clock, flags }, job);
    const result = await householdBalances(head);
    // Nobody vacuumed, so nobody owes anything.
    expect(result.ok && result.members.map((m) => [m.balance, m.history.length])).toEqual([[0, 1]]);
  });
});

describe('deleting expired notifications (ADR-0014 §7, clarification)', () => {
  /** How many rows one statement touches under the row-level security of household `householdId`. */
  const inIt = async (householdId: string, statement: string) => {
    const client = await test.context.db.$client.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('householdr.household_id', $1, true)", [householdId]);
      const { rowCount } = await client.query(statement);
      await client.query('commit');
      return rowCount;
    } finally {
      client.release();
    }
  };
  const kept = (householdId: string) => inIt(householdId, 'select 1 from notifications');

  it('is what the worker does with the scheduled job, whatever the flags, with what a list left out', async () => {
    const clock = settableClock(Temporal.Instant.from(draftTime));
    const { householdId, head } = await started(test.context.db, clock);
    await addTask(head, {
      name: 'Vacuum',
      duration: 30,
      frequency: 'weekly',
      start: '2026-10-14',
      onMiss: 'roll over',
    });
    const context = { ...test.context, clock };
    // Robin hears that the scheduler's draft is ready.
    await draftScheduledPlan(
      { ...context, flags: settableFlags() },
      { household: householdId, week: '2026-10-12' },
    );
    expect(await kept(householdId)).toBe(1);
    // The morning e-mail of Wednesday had no room for the vacuuming (ADR-0014 §5, clarification).
    const leaveOut = "update assignments set unlisted_on = '2026-10-14'";
    expect(await inIt(householdId, leaveOut)).toBe(1);
    clock.advance({ hours: 91 * 24 });
    const queue = await workQueues({
      ...context,
      flags: settableFlags(),
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
    });
    try {
      await queue.send('expired-notifications', {});
      // Draining runs the queue's jobs at once, without waiting out the worker's polls (TEST-2).
      expect(await queue.drain('expired-notifications')).toMatchObject({ failed: 0 });
      expect(await kept(householdId)).toBe(0);
      const leftOut = 'select 1 from assignments where unlisted_on is not null';
      expect(await inIt(householdId, leftOut)).toBe(0);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('deleting expired consent records (ADR-0012 §5, clarifications)', () => {
  it('is what the worker does with the scheduled job, whatever the flags', async () => {
    const clock = settableClock(Temporal.Instant.from(draftTime));
    const { db } = test.context;
    const { householdId } = await started(db, clock);
    const givenBy = await createTestAccount(test.context.auth, {
      email: `pat-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    /** Runs one statement under the household's row-level security. */
    const inIt = async (statement: string, values: unknown[] = []) => {
      const client = await db.$client.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('householdr.household_id', $1, true)", [householdId]);
        const { rowCount } = await client.query(statement, values);
        await client.query('commit');
        return rowCount;
      } finally {
        client.release();
      }
    };
    await inIt(
      `insert into parental_consents
        (household_id, child_name, profile_deleted_at, given_by, given_at, text, language)
      values ($1, 'Kim', $2, $3, $2, 'I consent.', 'en')`,
      [householdId, draftTime, givenBy],
    );
    const kept = () => inIt('select 1 from parental_consents');
    const queue = await workQueues({
      ...test.context,
      clock,
      flags: settableFlags(),
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
    });
    const run = async () => {
      await queue.send('expired-consents', {});
      expect(await queue.drain('expired-consents')).toMatchObject({ failed: 0 });
    };
    try {
      await run();
      expect(await kept()).toBe(1);
      clock.advance({ hours: 366 * 24 });
      await run();
      expect(await kept()).toBe(0);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('deleting closed households (ADR-0012 §6, ADR-0018 §2, clarifications)', () => {
  it('is what the worker does with the scheduled job, whatever the flags', async () => {
    const clock = settableClock(Temporal.Instant.from(draftTime));
    const { db } = test.context;
    const { householdId } = await started(db, clock);
    /** How many rows one statement touches under the household's row-level security. */
    const inIt = async (statement: string, values: unknown[] = []) => {
      const client = await db.$client.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('householdr.household_id', $1, true)", [householdId]);
        const { rowCount } = await client.query(statement, values);
        await client.query('commit');
        return rowCount;
      } finally {
        client.release();
      }
    };
    expect(await inIt('update households set closed_at = $1', [draftTime])).toBe(1);
    const queue = await workQueues({
      ...test.context,
      clock,
      flags: settableFlags(),
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
    });
    const run = async () => {
      await queue.send('closed-households', {});
      expect(await queue.drain('closed-households')).toMatchObject({ failed: 0 });
    };
    try {
      clock.advance({ hours: 14 * 24 });
      await run();
      expect(await inIt('select 1 from households')).toBe(1);
      clock.advance({ seconds: 1 });
      await run();
      expect(await inIt('select 1 from households')).toBe(0);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});

describe('children who turn 18 (ADR-0010 §7)', () => {
  it('become adults with the scheduled job, whatever the flags', async () => {
    const clock = settableClock(Temporal.Instant.from('2026-10-08T21:03:00Z'));
    const { db } = test.context;
    const { householdId } = await started(db, clock);
    // Rows touched under the household's row-level security.
    const inIt = async (statement: string) => {
      const client = await db.$client.connect();
      try {
        await client.query('begin');
        await client.query("select set_config('householdr.household_id', $1, true)", [householdId]);
        const { rows } = await client.query<{ role: string }>(statement);
        await client.query('commit');
        return rows;
      } finally {
        client.release();
      }
    };
    await inIt(
      `insert into members (household_id, name, role, birth_date) values ('${householdId}', 'Kim', 'child', '2008-10-09')`,
    );
    const queue = await workQueues({
      ...test.context,
      clock,
      flags: settableFlags(),
      mailer: recordingMailer(),
      push: null,
      origin: 'https://householdr.example.org',
    });
    const run = async () => {
      await queue.send('coming-of-age', {});
      expect(await queue.drain('coming-of-age')).toMatchObject({ failed: 0 });
      return inIt("select role from members where name = 'Kim'");
    };
    try {
      expect(await run()).toEqual([{ role: 'child' }]);
      // An hour later it is the 9th in Brussels.
      clock.advance({ hours: 1 });
      expect(await run()).toEqual([{ role: 'adult' }]);
    } finally {
      await queue.stop({ graceful: false });
    }
  });
});
