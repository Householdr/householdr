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

const ran = async () =>
  (
    await test.owner.$client.query<{ hash: string }>(
      'select hash from drizzle.__drizzle_migrations order by id',
    )
  ).rows;

describe('migrateDatabase', () => {
  it('connects as the owner, skips the migrations that ran, and lets the app role in again', async () => {
    const before = await ran();
    await test.owner.$client.query('revoke select on public.households from householdr_test_app');
    await migrateDatabase({ MIGRATION_DATABASE_URL: test.ownerUrl, DATABASE_URL: test.url });
    expect(await ran()).toEqual(before);
    const { rows } = await test.owner.$client.query<{ allowed: boolean }>(
      "select has_table_privilege('householdr_test_app', 'public.households', 'select') as allowed",
    );
    expect(rows).toEqual([{ allowed: true }]);
  });

  it('needs both connections', async () => {
    await expect(migrateDatabase({ DATABASE_URL: test.url })).rejects.toThrow(
      'Set MIGRATION_DATABASE_URL (.env.example).',
    );
    await expect(migrateDatabase({ MIGRATION_DATABASE_URL: test.ownerUrl })).rejects.toThrow(
      'Set DATABASE_URL (.env.example).',
    );
  });
});
