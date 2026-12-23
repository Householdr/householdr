import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Database, type Transaction } from './connection';
import { breakConnections, testDatabase } from './testing';

let test: Awaited<ReturnType<typeof testDatabase>>;
beforeAll(async () => {
  test = await testDatabase();
});
afterAll(() => test.close());

/** The process of the server's that `db` is connected to. */
const backend = async (db: Database | Transaction) => {
  const { rows } = await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
  return rows[0]?.pid;
};

/** A pool of its own, a way to break its connections, what it reported, and its first report. */
async function connected() {
  const reported: Error[] = [];
  let report = () => {};
  const first = new Promise<void>((resolve) => (report = resolve));
  const name = crypto.randomUUID();
  const connection = await connect(`${test.url}&application_name=${name}`, (error) => {
    reported.push(error);
    report();
  });
  return { ...connection, breakAll: () => breakConnections(name), reported, first };
}

describe('a connection that breaks (CODE-3)', () => {
  it('is reported while it is idle, and the next query gets a new one', async () => {
    const { db, close, breakAll, reported, first } = await connected();
    try {
      const pid = await backend(db);
      await breakAll();
      await first;
      expect(reported).toMatchObject([{ code: '57P01' }]);
      expect(await backend(db)).not.toBe(pid);
    } finally {
      await close();
    }
  });

  it('is reported in a transaction, which fails, and the next query gets a new one', async () => {
    const { db, close, breakAll, reported, first } = await connected();
    try {
      let pid: number | undefined;
      const work = db.transaction(async (tx) => {
        pid = await backend(tx);
        await breakAll();
        await first;
        await backend(tx);
      });
      await expect(work).rejects.toThrow();
      expect(reported[0]).toMatchObject({ code: '57P01' });
      expect(await backend(db)).not.toBe(pid);
    } finally {
      await close();
    }
  });
});
