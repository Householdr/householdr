import {
  accountEmails,
  accounts,
  dataExports,
  inHousehold,
  members,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { testDatabase, startTestQueue } from '@householdr/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settableClock } from '../testing';
import {
  askDataExport,
  buildDataExport,
  dataExportOf,
  deleteExpiredExports,
  downloadDataExport,
} from './data-export';

// Asking for, building and downloading an account's export (ADR-0012 §5, §6, clarification), on a
// real database (TEST-11) with a clock the tests set (TEST-2). What it holds is export-account's.

let db: Database;
let owner: Database;
let close: () => Promise<void>;
let queue: JobQueue;
beforeAll(async () => {
  ({ db, owner, close } = await testDatabase());
  queue = await startTestQueue(db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await close();
});

let next = 0;
/** An account of its own for each test, as its context, with a clock of its own. */
const signedIn = async () => {
  const [row] = await db
    .insert(accounts)
    .values({ name: 'Robin', email: `robin-${String(++next)}@example.org`, culture: 'en-BE' })
    .returning({ id: accounts.id });
  if (!row) throw new Error('No account');
  const context = {
    db,
    queue,
    account: row.id,
    recentSignIn: true,
    templateName: (key: string) => key,
    clock: settableClock(Temporal.Instant.from('2026-10-08T08:00:00Z')),
    counterKey: (kind: string, account: string) => `${kind} ${account}`,
  };
  const rowOf = async () => {
    const [kept] = await db.select().from(dataExports).where(eq(dataExports.accountId, row.id));
    return kept;
  };
  const asked = async () => {
    expect(await askDataExport(context)).toEqual({ ok: true });
    const id = (await rowOf())?.id;
    if (!id) throw new Error('No export');
    return id;
  };
  return {
    context,
    rowOf,
    asked,
    state: async () => {
      const found = await dataExportOf(context);
      return found.ok ? found.state : found.error;
    },
    emails: () => db.$count(accountEmails, eq(accountEmails.accountId, row.id)),
  };
};

describe('one export at a time (ADR-0012 §6, clarification)', () => {
  it('can be asked for again once the last is downloaded, which it replaces', async () => {
    const { context, asked, state, rowOf } = await signedIn();
    expect(await state()).toBe('none');
    const first = await asked();
    expect(await state()).toBe('preparing');
    expect(await askDataExport(context)).toEqual({ ok: false, error: 'waiting' });
    await buildDataExport(context, first);
    expect(await state()).toBe('ready');
    expect(await askDataExport(context)).toEqual({ ok: false, error: 'waiting' });
    expect(await downloadDataExport(context)).toMatchObject({ ok: true });
    expect(await state()).toBe('downloaded');
    // As often as they like, while it is there.
    expect(await downloadDataExport(context)).toMatchObject({ ok: true });

    const second = await asked();
    expect(second).not.toBe(first);
    expect(await state()).toBe('preparing');
    expect(await downloadDataExport(context)).toEqual({ ok: false, error: 'not-found' });
    // The first's job, late: it fills nothing.
    await buildDataExport(context, first);
    expect(await rowOf()).toMatchObject({ id: second, file: null });
  });

  it('can be asked for again once the last has expired, built or not', async () => {
    const { context, asked, state } = await signedIn();
    await asked();
    // Not before every try the queue gives it is over, each as long as it may run.
    const settings = await queue.getQueue('data-export');
    const { retryLimit = 0, retryDelay = 0, expireInSeconds = 0 } = settings ?? {};
    // pg-boss waits at most twice the delay after the first try, and doubles that each time.
    const waits = Array.from({ length: retryLimit }, (_, retry) => retryDelay * 2 ** (retry + 1));
    const tries = waits.reduce((sum, wait) => sum + wait, (retryLimit + 1) * expireInSeconds);
    expect(tries).toBeGreaterThan(0);
    context.clock.advance({ seconds: tries });
    expect(await state()).toBe('preparing');
    // A worker that stopped during the last one gave nothing up, yet a new one can be asked for.
    context.clock.advance({ seconds: expireInSeconds });
    expect(await state()).toBe('none');
    await buildDataExport(context, await asked());
    context.clock.advance({ hours: 24 });
    expect(await state()).toBe('none');
    await asked();
  });

  it('lets only one of several asked for at once through (TEST-10)', async () => {
    const { context } = await signedIn();
    const jobs = () =>
      owner
        .execute<{ count: number }>(
          sql`select count(*)::int as count from pgboss.job where name = 'data-export'`,
        )
        .then(({ rows }) => rows[0]?.count ?? 0);
    const before = await jobs();
    const results = await Promise.all(Array.from({ length: 3 }, () => askDataExport(context)));
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok && result.error === 'waiting')).toHaveLength(2);
    expect(await jobs()).toBe(before + 1);
    // Those that didn't go through count for nothing: two more this hour.
    for (let time = 0; time < 2; time++) {
      const [row] = await db
        .select({ id: dataExports.id })
        .from(dataExports)
        .where(eq(dataExports.accountId, context.account));
      await buildDataExport(context, row?.id ?? '');
      await downloadDataExport(context);
      expect(await askDataExport(context)).toEqual({ ok: true });
    }
  });

  it('is asked for at most 3 times an hour and 12 a day (SEC-9, ADR-0017 §5)', async () => {
    const { context, asked, state } = await signedIn();
    const round = async () => {
      await buildDataExport(context, await asked());
      await downloadDataExport(context);
    };
    for (let hour = 0; hour < 4; hour++) {
      for (let time = 0; time < 3; time++) await round();
      expect(await askDataExport(context)).toEqual({ ok: false, error: 'later' });
      // The last one is still there.
      expect(await state()).toBe('downloaded');
      context.clock.advance({ hours: 1 });
    }
    // The hour is over, the day isn't.
    expect(await askDataExport(context)).toEqual({ ok: false, error: 'later' });
    context.clock.advance({ hours: 21 });
    await round();
  });
});

describe('building it', () => {
  it('keeps it for 24 hours from when it is built, and tells the account once', async () => {
    const { context, asked, rowOf, emails } = await signedIn();
    const id = await asked();
    context.clock.advance({ hours: 1 });
    await buildDataExport(context, id);
    const built = await rowOf();
    expect(built?.expiresAt).toEqual(new Date('2026-10-09T09:00:00Z'));
    expect(JSON.parse(built?.file ?? '')).toMatchObject({
      madeAt: '2026-10-08T09:00:00Z',
      account: { name: 'Robin' },
      households: [],
    });
    // The job again (CODE-19), also at the same time.
    context.clock.advance({ hours: 1 });
    await Promise.all([buildDataExport(context, id), buildDataExport(context, id)]);
    expect(await rowOf()).toEqual(built);
    expect(await emails()).toBe(1);
  });

  it('tells the account once when two jobs build it at the same time (TEST-10)', async () => {
    const { context, asked, emails } = await signedIn();
    const id = await asked();
    await Promise.all([buildDataExport(context, id), buildDataExport(context, id)]);
    expect(await emails()).toBe(1);
  });

  it('does nothing once the account is gone, whose export goes with it (ADR-0012 §5)', async () => {
    const { context, asked, rowOf } = await signedIn();
    const id = await asked();
    await db.delete(accounts).where(eq(accounts.id, context.account));
    await expect(buildDataExport(context, id)).resolves.toBeUndefined();
    expect(await rowOf()).toBeUndefined();
  });

  it('stays when the last try fails after it was built (CODE-19)', async () => {
    const { context, asked, state, emails } = await signedIn();
    const id = await asked();
    // What is written is kept, but the answer that it is gets lost.
    const lost = new Proxy(db, {
      get: (target, key) =>
        key === 'transaction'
          ? async (work: Parameters<Database['transaction']>[0]) => {
              await target.transaction(work);
              throw new Error('Connection lost');
            }
          : (Reflect.get(target, key) as unknown),
    });
    await expect(buildDataExport({ ...context, db: lost }, id, { last: true })).rejects.toThrow();
    expect(await state()).toBe('ready');
    expect(await emails()).toBe(1);
  });

  it('is tried again when it fails, without saying what was in it, and given up at the last try', async () => {
    const { context, asked, state, emails } = await signedIn();
    const id = await asked();
    // The database refuses to keep the file, in words that quote it.
    await owner.execute(sql`
      create function auth.refuse_file() returns trigger language plpgsql as
        $$ begin raise exception 'refused: %', new.file; end $$`);
    await owner.execute(sql`
      create trigger refuse_file before update of file on auth.data_exports
        for each row execute function auth.refuse_file()`);
    try {
      const failure = async (last: boolean) =>
        buildDataExport(context, id, { last }).then(
          () => undefined,
          (error: unknown) => error as Error & { code?: string },
        );
      const error = await failure(false);
      expect(error).toMatchObject({
        message: 'The data export could not be built.',
        code: 'P0001',
      });
      expect(error?.cause).toBeUndefined();
      expect(await state()).toBe('preparing');
      expect(await failure(true)).toBeInstanceOf(Error);
      expect(await state()).toBe('none');
      expect(await emails()).toBe(0);
    } finally {
      await owner.execute(sql`drop function auth.refuse_file cascade`);
    }
  });
});

describe('a recent sign-in (ADR-0010 §6, clarification)', () => {
  it('is needed to ask for one, which without it starts nothing', async () => {
    const { context, state, rowOf } = await signedIn();
    const old = { ...context, recentSignIn: false };
    expect(await dataExportOf(old)).toEqual({ ok: true, state: 'none', confirm: true });
    expect(await askDataExport(old)).toEqual({ ok: false, error: 'not-recent' });
    expect(await rowOf()).toBeUndefined();
    // Refused before it counts: three more go through this hour.
    for (let time = 0; time < 3; time++) await askDataExport(old);
    expect(await dataExportOf(context)).toEqual({ ok: true, state: 'none', confirm: false });
    expect(await askDataExport(context)).toEqual({ ok: true });
    expect(await state()).toBe('preparing');
  });

  it('is needed to download it, which without it stays to be downloaded', async () => {
    const { context, asked, state } = await signedIn();
    await buildDataExport(context, await asked());
    const old = { ...context, recentSignIn: false };
    expect(await downloadDataExport(old)).toEqual({ ok: false, error: 'not-recent' });
    expect(await state()).toBe('ready');
    expect(await downloadDataExport(context)).toMatchObject({ ok: true });
    // Downloaded before or not.
    expect(await downloadDataExport(old)).toEqual({ ok: false, error: 'not-recent' });
  });
});

describe('whose export it is (ADR-0018 §2, SEC-3)', () => {
  it('is only ever the signed-in account’s own, at every step', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    const id = await robin.asked();
    expect([await robin.state(), await sam.state()]).toEqual(['preparing', 'none']);
    // Sam's is another one, and neither replaces nor waits for Robin's.
    await buildDataExport(sam.context, await sam.asked());
    expect([await robin.state(), await sam.state()]).toEqual(['preparing', 'ready']);
    await buildDataExport(robin.context, id);
    for (const { context, rowOf } of [robin, sam]) {
      const downloaded = await downloadDataExport(context);
      expect(downloaded).toEqual({ ok: true, file: (await rowOf())?.file });
      const [own] = await db.select().from(accounts).where(eq(accounts.id, context.account));
      expect(downloaded.ok && JSON.parse(downloaded.file)).toMatchObject({
        account: { email: own?.email },
      });
    }
  });
});

describe('downloading it', () => {
  it('gives the account its own file until it expires, never another’s (SEC-3, ADR-0018 §2)', async () => {
    const [robin, sam] = [await signedIn(), await signedIn()];
    await buildDataExport(robin.context, await robin.asked());
    expect(await downloadDataExport(sam.context)).toEqual({ ok: false, error: 'not-found' });
    // Someone else in the same household gets nothing either.
    const household = crypto.randomUUID();
    await inHousehold(db, household, async (tx) => {
      await tx.execute(sql`insert into households (id, name, country, language, time_zone, week_start_day)
        values (${household}, 'Ash Lane', 'BE', 'en', 'Europe/Brussels', 1)`);
      for (const { context } of [robin, sam]) {
        await tx.insert(members).values({
          householdId: household,
          name: 'A head',
          role: 'head',
          accountId: context.account,
        });
      }
    });
    expect(await downloadDataExport(sam.context)).toEqual({ ok: false, error: 'not-found' });
    robin.context.clock.advance({ hours: 23, minutes: 59 });
    expect(await downloadDataExport(robin.context)).toMatchObject({ ok: true });
    robin.context.clock.advance({ minutes: 1 });
    // Before the job that deletes it has run, too.
    expect(await downloadDataExport(robin.context)).toEqual({ ok: false, error: 'not-found' });
  });
});

describe('deleteExpiredExports (ADR-0012 §5)', () => {
  it('deletes those whose 24 hours are over, downloaded or not, and no others', async () => {
    const [early, late] = [await signedIn(), await signedIn()];
    await buildDataExport(early.context, await early.asked());
    late.context.clock.advance({ minutes: 1 });
    await buildDataExport(late.context, await late.asked());
    early.context.clock.advance({ hours: 24 });
    await deleteExpiredExports(early.context);
    expect(await early.rowOf()).toBeUndefined();
    expect(await late.rowOf()).toBeDefined();
    await deleteExpiredExports(early.context);
  });
});
