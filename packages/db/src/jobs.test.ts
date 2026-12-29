import { inspect } from 'node:util';
import { sql } from 'drizzle-orm';
import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Database } from './connection';
import { jobQueue, queueJob, type Jobs } from './jobs';
import { migrate } from './migrate';
import { refusal, testDatabase, startTestQueue } from './testing';

// The job queue (ADR-0008 §10, clarification), on a real database (TEST-11).

let db: Database;
let owner: Database;
let close: () => Promise<void>;
let queue: PgBoss;

beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

const waiting = () => queue.fetch('account-email', { batchSize: 100 });

describe('the job queue', () => {
  it('commits a job with the change that queued it', async () => {
    const id = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await queueJob(queue, tx, 'account-email', { id });
    });
    expect((await waiting()).map((job) => job.data)).toEqual([{ id }]);
  });

  it('rolls a job back with the change that queued it', async () => {
    const id = crypto.randomUUID();
    await db
      .transaction(async (tx) => {
        await queueJob(queue, tx, 'account-email', { id });
        throw new Error('The change fails.');
      })
      .catch(() => undefined);
    expect(await waiting()).toEqual([]);
  });

  it('is created by the migration step, which can run again', async () => {
    await expect(migrate(owner, 'householdr_test_app')).resolves.toBeUndefined();
    const tables = await db.execute<{ name: string }>(
      sql`select table_name as name from information_schema.tables where table_schema = 'pgboss' and table_name = 'queue'`,
    );
    expect(tables.rows).toEqual([{ name: 'queue' }]);
  });

  it('brings a queue that exists up to its options, when migrated again', async () => {
    // An instance that has the queue from a release whose options were different.
    await owner.execute(
      sql`update pgboss.queue set retry_limit = 3, retry_delay = 5, retry_backoff = false
        where name = 'account-email'`,
    );
    await migrate(owner, 'householdr_test_app');
    expect(await queue.getQueue('account-email')).toMatchObject({
      retryLimit: 10,
      retryDelay: 60,
      retryBackoff: true,
    });
  });

  it.each(['notification-push', 'morning-email', 'same-day-email'] as const)(
    'keeps a finished job of %s for a day, on a queue that exists too (ADR-0012 §2, SEC-10)',
    async (name) => {
      const day = 24 * 60 * 60;
      expect(await queue.getQueue(name)).toMatchObject({ deleteAfterSeconds: day });
      // An instance that has the queue from before, with pg-boss's default of 7 days.
      await owner.execute(
        sql`update pgboss.queue set deletion_seconds = ${7 * day} where name = ${name}`,
      );
      await migrate(owner, 'householdr_test_app');
      expect(await queue.getQueue(name)).toMatchObject({ deleteAfterSeconds: day });
      // Each job carries it, from when it is queued.
      const id = crypto.randomUUID();
      await db.transaction((tx) =>
        queueJob(queue, tx, name, {
          household: crypto.randomUUID(),
          notification: id,
          member: id,
        }),
      );
      const jobs = await db.execute<{ kept: number }>(
        sql`select deletion_seconds as kept from pgboss.job
          where name = ${name} and singleton_key = ${id}`,
      );
      expect(jobs.rows).toEqual([{ kept: day }]);
      await queue.deleteQueuedJobs(name);
    },
  );

  it('stops migrating at a queue whose policy changed, which pg-boss can’t change', async () => {
    await owner.execute(sql`update pgboss.queue set policy = 'standard' where name = 'plan-tick'`);
    try {
      await expect(migrate(owner, 'householdr_test_app')).rejects.toThrow(
        'The queue plan-tick has the policy standard, not exclusive',
      );
    } finally {
      await owner.execute(
        sql`update pgboss.queue set policy = 'exclusive' where name = 'plan-tick'`,
      );
    }
    await expect(migrate(owner, 'householdr_test_app')).resolves.toBeUndefined();
  });

  it('stops migrating at a queue whose partitioning changed, which pg-boss can’t change', async () => {
    await owner.execute(sql`update pgboss.queue set partition = true where name = 'account-email'`);
    try {
      await expect(migrate(owner, 'householdr_test_app')).rejects.toThrow(
        'The queue account-email has the partition true, not false',
      );
    } finally {
      await owner.execute(
        sql`update pgboss.queue set partition = false where name = 'account-email'`,
      );
    }
    await expect(migrate(owner, 'householdr_test_app')).resolves.toBeUndefined();
  });

  it('sends a job to delete expired notifications (ADR-0014 §7), consent records and security records (ADR-0012 §5) and closed households (ADR-0012 §6) every night, one for inactive accounts and households (ADR-0012 §5) every day just after noon, expired sign-up links and old account e-mails (ADR-0012 §5) and push times (ADR-0014 §4) every hour, one for the children who turn 18 (ADR-0010 §7) and one for those who take their account over (ADR-0043 §1) every hour, what the operator checks with them (§3) every morning, expired data exports (ADR-0012 §5) every 5 minutes, and the plans’, pushes’ and morning e-mails’ ticks every minute (ADR-0008 §10, ADR-0014 §5, §7)', async () => {
    const schedules = await queue.getSchedules();
    expect(schedules.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      expect.objectContaining({ name: 'closed-households', cron: '29 4 * * *' }),
      expect.objectContaining({ name: 'coming-of-age', cron: '3 * * * *' }),
      expect.objectContaining({ name: 'email-tick', cron: '* * * * *' }),
      expect.objectContaining({ name: 'expired-account-emails', cron: '37 * * * *' }),
      expect.objectContaining({ name: 'expired-consents', cron: '11 4 * * *' }),
      expect.objectContaining({ name: 'expired-data-exports', cron: '*/5 * * * *' }),
      expect.objectContaining({ name: 'expired-device-requests', cron: '51 4 * * *' }),
      expect.objectContaining({ name: 'expired-notifications', cron: '41 3 * * *' }),
      expect.objectContaining({ name: 'expired-pushes', cron: '53 * * * *' }),
      expect.objectContaining({ name: 'expired-security-records', cron: '47 4 * * *' }),
      expect.objectContaining({ name: 'expired-sign-up-links', cron: '23 * * * *' }),
      expect.objectContaining({ name: 'inactivity', cron: '7 12 * * *' }),
      expect.objectContaining({ name: 'plan-tick', cron: '* * * * *' }),
      expect.objectContaining({ name: 'push-tick', cron: '* * * * *' }),
      expect.objectContaining({ name: 'take-over-checks', cron: '17 6 * * *' }),
      expect.objectContaining({ name: 'take-overs', cron: '13 * * * *' }),
    ]);
  });

  it('queues a notification’s push once while it waits, by its key (ADR-0014 §7)', async () => {
    const household = crypto.randomUUID();
    const notification = crypto.randomUUID();
    const send = () =>
      db.transaction((tx) => queueJob(queue, tx, 'notification-push', { household, notification }));
    await send();
    await send();
    const waitingPushes = await queue.fetch('notification-push', { batchSize: 10 });
    expect(waitingPushes.map((job) => job.data)).toEqual([{ household, notification }]);
  });

  it('queues a member’s morning e-mail once while it waits, by its key (ADR-0014 §5)', async () => {
    const household = crypto.randomUUID();
    const member = crypto.randomUUID();
    const send = () =>
      db.transaction((tx) => queueJob(queue, tx, 'morning-email', { household, member }));
    await send();
    await send();
    const waitingEmails = await queue.fetch('morning-email', { batchSize: 10 });
    expect(waitingEmails.map((job) => job.data)).toEqual([{ household, member }]);
  });

  it('queues a notification’s same-day e-mail once while it waits, by its key (ADR-0014 §5)', async () => {
    const household = crypto.randomUUID();
    const notification = crypto.randomUUID();
    const send = () =>
      db.transaction((tx) => queueJob(queue, tx, 'same-day-email', { household, notification }));
    await send();
    await send();
    const waitingEmails = await queue.fetch('same-day-email', { batchSize: 10 });
    expect(waitingEmails.map((job) => job.data)).toEqual([{ household, notification }]);
  });

  it('queues a job to run not before a moment (ADR-0035)', async () => {
    const data = {
      ...{ household: crypto.randomUUID(), member: crypto.randomUUID() },
      closedAt: '2026-10-08T08:00:00.000Z',
    };
    const from = Temporal.Now.instant().add({ hours: 24 });
    await db.transaction((tx) => queueJob(queue, tx, 'household-closed-email', data, from));
    expect(await queue.fetch('household-closed-email')).toEqual([]);
    const jobs = await queue.findJobs('household-closed-email');
    expect(jobs).toMatchObject([{ data, startAfter: new Date(from.epochMilliseconds) }]);
  });

  it('queues a household’s step for a week once while it waits, by its key (ADR-0008 §10)', async () => {
    const household = crypto.randomUUID();
    const send = (week: string) =>
      db.transaction((tx) => queueJob(queue, tx, 'plan-draft', { household, week }));
    await send('2026-10-12');
    await send('2026-10-12');
    await send('2026-10-19');
    await db.transaction((tx) =>
      queueJob(queue, tx, 'plan-draft', { household: crypto.randomUUID(), week: '2026-10-12' }),
    );
    const jobs = await queue.fetch<Jobs['plan-draft']>('plan-draft', { batchSize: 100 });
    // The queue hands out jobs of the same priority in no fixed order.
    const weeks = jobs.filter((job) => job.data.household === household).map((job) => job.data);
    expect(weeks.sort((a, b) => a.week.localeCompare(b.week))).toEqual([
      { household, week: '2026-10-12' },
      { household, week: '2026-10-19' },
    ]);
    expect(jobs).toHaveLength(3);
  });
});

/** PostgreSQL's code for a statement the role lacks the privilege for. */
const insufficientPrivilege = '42501';

// pg-boss's "Runtime roles" (GHSA-hv8m-hv26-jwwv): the migration step runs pg-boss with
// `migrate: true` as the tables' owner, and that runs the commands stored in `bam` as the owner. The
// app's role, which the app and the worker run as with `migrate: false`, mustn't be able to store one.
describe('the app’s role in pg-boss’s tables (ADR-0008 §9, clarification)', () => {
  it('can’t store, change or remove a command that the migration step runs', async () => {
    const store = sql`insert into pgboss.bam (name, version, status, table_name, command)
      values ('stored', 1, 'completed', 'job', 'select 1')`;
    expect(await refusal(db.execute(store))).toBe(insufficientPrivilege);
    expect(await refusal(db.execute(sql`update pgboss.bam set command = 'select 1'`))).toBe(
      insufficientPrivilege,
    );
    expect(await refusal(db.execute(sql`delete from pgboss.bam`))).toBe(insufficientPrivilege);
  });

  it('changes only the times a runtime instance stamps in pg-boss’s version row', async () => {
    await expect(
      db.execute(sql`update pgboss.version set cron_on = cron_on, flow_on = flow_on,
        reindex_on = reindex_on, monitor_backoff_on = monitor_backoff_on`),
    ).resolves.toBeDefined();
    // Only an instance with `migrate: true` stamps `bam_on`, as it runs the stored commands.
    for (const change of [
      sql`update pgboss.version set bam_on = bam_on`,
      sql`update pgboss.version set version = version`,
      sql`insert into pgboss.version (version) values (0)`,
      sql`delete from pgboss.version`,
    ]) {
      expect(await refusal(db.execute(change))).toBe(insufficientPrivilege);
    }
  });

  it('loses what a database migrated before granted it, once migrated again', async () => {
    await owner.execute(
      sql`grant insert, update, delete on pgboss.bam, pgboss.version to householdr_test_app`,
    );
    await migrate(owner, 'householdr_test_app');
    expect(await refusal(db.execute(sql`update pgboss.bam set command = 'select 1'`))).toBe(
      insufficientPrivilege,
    );
    expect(await refusal(db.execute(sql`update pgboss.version set bam_on = bam_on`))).toBe(
      insufficientPrivilege,
    );
    await expect(
      db.execute(sql`update pgboss.version set cron_on = cron_on`),
    ).resolves.toBeDefined();
  });

  it('changes all its grants at once, or none of them', async () => {
    // A database whose app role has nothing on pg-boss's queue table, and a migration that fails at
    // its last grant, after the schema-wide grant that gives it back.
    await owner.execute(sql`revoke all on pgboss.queue from householdr_test_app`);
    await owner.execute(sql`alter table pgboss.version rename column reindex_on to reindexed_on`);
    try {
      await expect(migrate(owner, 'householdr_test_app')).rejects.toThrow(/grant update \(cron_on/);
      expect(await refusal(db.execute(sql`select 1 from pgboss.queue limit 1`))).toBe(
        insufficientPrivilege,
      );
    } finally {
      await owner.execute(sql`alter table pgboss.version rename column reindexed_on to reindex_on`);
      await migrate(owner, 'householdr_test_app');
    }
    await expect(db.execute(sql`select 1 from pgboss.queue limit 1`)).resolves.toBeDefined();
  });

  it('runs none of pg-boss’s functions with their owner’s rights', async () => {
    // One that did could write to `bam` for the app's role (ADR-0008 §9, clarification).
    const definers = await db.execute<{ name: string }>(
      sql`select proname as name from pg_proc
        where pronamespace = 'pgboss'::regnamespace and prosecdef`,
    );
    expect(definers.rows).toEqual([]);
  });

  it('sends, fetches and completes a job, and starts the worker’s queue', async () => {
    const id = crypto.randomUUID();
    await queue.send('account-email', { id });
    const [job] = await queue.fetch('account-email');
    if (!job) throw new Error('Nothing fetched');
    expect(job.data).toEqual({ id });
    await queue.complete('account-email', job.id);
    expect(await queue.findJobs('account-email', { id: job.id })).toMatchObject([
      { state: 'completed' },
    ]);

    const errors: unknown[] = [];
    const worker = jobQueue(db, { worker: true, onError: (error) => errors.push(error) });
    await worker.start();
    await worker.stop({ graceful: false });
    expect(errors).toEqual([]);
  });

  it('reports a worker’s failed query as an error, with its queue and code only', async () => {
    let report: (error: Error) => void = () => {};
    const reported = new Promise<Error>((resolve) => (report = resolve));
    const worker = await jobQueue(db, {
      onError: (error) => {
        report(error);
      },
    }).start();
    const failure = { code: '57P01', detail: 'Key (name)=(Robin)' };
    const query = vi
      .spyOn(db.$client, 'query')
      .mockRejectedValue(Object.assign(new Error('terminating connection'), failure));
    try {
      await worker.work('push-tick', () => Promise.resolve());
      const error = await reported;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/^terminating connection \(Queue: push-tick, /);
      expect(error).toMatchObject({ code: '57P01' });
      expect(inspect(error, { showHidden: true })).not.toContain('Robin');
    } finally {
      query.mockRestore();
      await worker.stop({ graceful: false });
    }
  });
});
