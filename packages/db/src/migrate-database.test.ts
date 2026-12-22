import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateDatabase } from './migrate-database';
import { testDatabase } from './testing';

// The migrate service (ADR-0008 §9, §13), on a real database (TEST-11). The test database is
// migrated already, as a running instance is before each upgrade.

let test: Awaited<ReturnType<typeof testDatabase>>;
beforeAll(async () => {
  test = await testDatabase();
});
afterAll(() => test.close());

type Connected = typeof test;
const ran = async (on: Connected) =>
  (
    await on.owner.$client.query<{ hash: string }>(
      'select hash from drizzle.__drizzle_migrations order by id',
    )
  ).rows;
const allowed = async (role: string, table: string, privilege: string) =>
  (
    await test.owner.$client.query<{ allowed: boolean }>(
      'select has_table_privilege($1, $2, $3) as allowed',
      [role, table, privilege],
    )
  ).rows;

describe('migrateDatabase', () => {
  it('connects as the owner, skips the migrations that ran, and lets the app role in again', async () => {
    const before = await ran(test);
    await test.owner.$client.query('revoke select on public.households from householdr_test_app');
    await migrateDatabase({ MIGRATION_DATABASE_URL: test.ownerUrl, DATABASE_URL: test.url });
    expect(await ran(test)).toEqual(before);
    expect(await allowed('householdr_test_app', 'public.households', 'select')).toEqual([
      { allowed: true },
    ]);
  });

  it('refuses an app connection as the owner before it revokes the owner’s own rights', async () => {
    await expect(
      migrateDatabase({ MIGRATION_DATABASE_URL: test.ownerUrl, DATABASE_URL: test.ownerUrl }),
    ).rejects.toThrow(/DATABASE_URL connects as householdr_test, which is or acts as/);
    expect(await allowed('householdr_test', 'public.ledger_entries', 'update')).toEqual([
      { allowed: true },
    ]);
  });

  // A database of its own, migrated in full while the second run waits for the lock and then
  // applies nothing: slower than the default 5 s allows on a busy machine.
  it('applies each migration once when two runs start together', async () => {
    const empty = await testDatabase({ migrated: false });
    try {
      const env = { MIGRATION_DATABASE_URL: empty.ownerUrl, DATABASE_URL: empty.url };
      await Promise.all([migrateDatabase(env), migrateDatabase(env)]);
      expect(await ran(empty)).toEqual(await ran(test));
    } finally {
      await empty.close();
    }
  }, 30_000);

  it('needs both connections', async () => {
    await expect(migrateDatabase({ DATABASE_URL: test.url })).rejects.toThrow(
      'Set MIGRATION_DATABASE_URL (.env.example).',
    );
    await expect(migrateDatabase({ MIGRATION_DATABASE_URL: test.ownerUrl })).rejects.toThrow(
      'Set DATABASE_URL (.env.example).',
    );
  });
});
