import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { changesChannel } from './changes';
import { database, refuseBypass, type Database } from './connection';
import { jobQueue, type JobQueue } from './jobs';
import { migrate } from './migrate';

/**
 * The roles tests run as, neither a superuser nor BYPASSRLS (ADR-0008 §9, clarification): the
 * owner, which runs the migrations and owns the tables, and the app's, which row-level security
 * binds, as in production.
 */
const testRoles = { owner: 'householdr_test', app: 'householdr_test_app' };

/** `TEST_DATABASE_URL`: a superuser on a PostgreSQL server that tests may create databases on. */
export function testServerUrl() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'Set TEST_DATABASE_URL to a PostgreSQL server for the database tests (README).',
    );
  }
  return url;
}

/**
 * The variable that names the migrated database of this run, for its test files to copy: migrating
 * takes much longer than copying, and every file needs the same.
 */
const migratedDatabase = 'TEST_MIGRATED_DATABASE';

/**
 * Migrates one database before the test files run, which each copy it (`testDatabase`), and gives
 * how to drop it after them. Without a server, the tests that need one say so.
 */
export async function migrateOnce() {
  if (!process.env.TEST_DATABASE_URL) return;
  const { name, disconnect, close } = await testDatabase();
  // A database is copied only while nothing is connected to it.
  await disconnect();
  process.env[migratedDatabase] = name;
  return close;
}

/**
 * A fresh database for one test file, migrated by its owner unless `migrated` is false, and the
 * app's role connected to it, so row-level security applies as it does in production (TEST-11). It
 * is a copy of the run's migrated database, if there is one (`migrateOnce`).
 */
export async function testDatabase({ migrated = true } = {}) {
  const copied = migrated ? process.env[migratedDatabase] : undefined;
  const url = testServerUrl();
  const name = `householdr_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    // Test files run in parallel, so another one may create a role at the same moment.
    for (const role of Object.values(testRoles)) {
      await admin.query(`
        do $$ begin
          create role ${role} nologin;
        exception when duplicate_object or unique_violation then null;
        end $$`);
    }
    const from = copied ? `template ${copied}` : '';
    await admin.query(`create database ${name} owner ${testRoles.owner} ${from}`);
  } finally {
    await admin.end();
  }
  // The pools' `end` only asks their connections to close; dropping the database while one still
  // is would break it off mid-way.
  const open = new Set<pg.PoolClient>();
  const pools: pg.Pool[] = [];
  const connectAs = (role: string) => {
    const target = new URL(url);
    target.pathname = `/${name}`;
    target.searchParams.set('options', `-c role=${role}`);
    const pool = new pg.Pool({ connectionString: target.href });
    pool.on('connect', (client) => {
      open.add(client);
      client.on('end', () => open.delete(client));
    });
    pools.push(pool);
    return { pool, url: target.href };
  };
  const ownerConnection = connectAs(testRoles.owner);
  const owner = database(ownerConnection.pool);
  if (migrated && !copied) {
    await migrate(owner, testRoles.app);
    await steadyQueueClock(owner);
  }
  const app = connectAs(testRoles.app);
  await refuseBypass(app.pool);
  const disconnect = async () => {
    const closed = Array.from(open, (client) => new Promise((done) => client.once('end', done)));
    await Promise.all(pools.filter((pool) => !pool.ending).map((pool) => pool.end()));
    await Promise.all(closed);
  };
  return {
    name,
    /** The database as the app's role sees it. */
    db: database(app.pool),
    /** The database as its owner, which runs the migrations, sees it. */
    owner,
    /** Where to connect, as the app's role, for a process of its own such as a test server. */
    url: app.url,
    /** Where to connect as the owner, which runs the migrations. */
    ownerUrl: ownerConnection.url,
    disconnect,
    /**
     * Drops the database. In a hook, not in a test's body: PostgreSQL first writes everything on its
     * server to disk, which can take longer than a test may last while other files run.
     */
    close: async () => {
      await disconnect();
      const cleanup = new pg.Client({ connectionString: url });
      await cleanup.connect();
      try {
        // Not by force: PostgreSQL then waits for the connections that a test closed just before,
        // whose `end` only asks for it too, and says so of one that was left open.
        await cleanup.query(`drop database ${name}`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/**
 * Has the job queue read a clock that never goes back. WSL2's does, by up to a second or so every
 * 30 seconds (README): a job sent just before that is due only later, so a test that fetches it at
 * once doesn't find it.
 */
async function steadyQueueClock(owner: Database) {
  await owner.execute(sql`create sequence pgboss.latest_microsecond`);
  await owner.execute(
    sql.raw(`grant select, update on sequence pgboss.latest_microsecond to ${testRoles.app}`),
  );
  await owner.execute(sql`
    create or replace function pgboss.job_now() returns timestamp with time zone as $$
      select timestamptz 'epoch' + interval '1 microsecond' * setval(
        'pgboss.latest_microsecond',
        greatest(last_value, (extract(epoch from now()) * 1000000)::bigint)
      ) from pgboss.latest_microsecond
    $$ language sql stable`);
}

/**
 * What the database at `url` announces as changed (`announceChange`), for tests of what does and
 * what doesn't (ADR-0019 §2). `during` runs `work` and gives what it announced, by type, with the
 * household and whose action it was: exactly that, since announcements arrive in the order of their
 * transactions, between a mark of its own before and one after.
 */
export async function announcements(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query(`listen ${changesChannel}`);
  return {
    during: async (work: () => Promise<unknown>) => {
      const payloads: string[] = [];
      const hear = ({ payload = '' }: pg.Notification) => payloads.push(payload);
      const marked = async () => {
        const mark = randomUUID();
        await client.query('select pg_notify($1, $2)', [changesChannel, mark]);
        while (!payloads.includes(mark)) await once(client, 'notification');
        return payloads.indexOf(mark);
      };
      client.on('notification', hear);
      try {
        const start = await marked();
        await work();
        const end = await marked();
        return payloads
          .slice(start + 1, end)
          .map(
            (payload) =>
              JSON.parse(payload) as { household: string; type: string; by: string | null },
          );
      } finally {
        client.off('notification', hear);
      }
    },
    close: () => client.end(),
  };
}

/** Takes jobs and does none; tests of what is sent start a real queue (`startTestQueue`). */
export const idleQueue = { send: () => Promise.resolve(null) } as unknown as JobQueue;

/** The job queue over `db`, started; an error outside any job fails the test run. */
export const startTestQueue = (db: Database) =>
  jobQueue(db, {
    onError: (error) => {
      throw error;
    },
  }).start();

/**
 * Breaks the connections whose URL gives them the `application_name` `name`, as a restart of
 * PostgreSQL does.
 */
export async function breakConnections(name: string) {
  const admin = new pg.Client({ connectionString: testServerUrl() });
  await admin.connect();
  try {
    await admin.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1',
      [name],
    );
  } finally {
    await admin.end();
  }
}

/** PostgreSQL's code for a write that row-level security refuses. */
export const refusedByRowSecurity = '42501';

/**
 * Why the database refused `work`: the name of the constraint it broke, or the error code, such
 * as `refusedByRowSecurity`. Undefined if it went through.
 */
export async function refusal(work: Promise<unknown>): Promise<string | undefined> {
  try {
    await work;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string; code?: string } }).cause;
    return cause?.constraint ?? cause?.code ?? String(error);
  }
  return undefined;
}
