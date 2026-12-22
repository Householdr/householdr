import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { migrate as run } from 'drizzle-orm/node-postgres/migrator';
import type { Database } from './connection';
import { migrateJobs } from './jobs';

/** The versioned SQL migrations, oldest first (ADR-0008 §9, CODE-16). */
const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** The tables whose rows the app adds and reads, but never changes or deletes. */
const appendOnly = [
  // The activity log can't be edited or deleted by anyone in the household (ADR-0018 §5).
  'activity_log',
  // A balance changes by new entries only, never by editing history (ADR-0002 §7).
  'ledger_entries',
];

/**
 * Brings the database up to the latest migration, those already run skipped, and then pg-boss's
 * tables and queues (ADR-0008 §10, clarification). It runs as the owner of the tables, and lets
 * `appRole`, the role the app and the worker connect as, read and write their data and nothing
 * more (ADR-0008 §9, clarification): of an append-only table, only read and add, and of pg-boss's
 * own bookkeeping, only what its runtime instances write. It sets these grants again on every run,
 * so it corrects a database migrated before.
 */
export async function migrate(db: Database, appRole: string) {
  await run(db, { migrationsFolder });
  await migrateJobs(db);
  const app = sql.identifier(appRole);
  // In one transaction: the app and the worker stay connected while this runs, and their role must
  // never hold the schema-wide grants below without the revokes that narrow them.
  await db.transaction(async (tx) => {
    for (const name of ['public', 'auth', 'pgboss']) {
      const schema = sql.identifier(name);
      await tx.execute(sql`grant usage on schema ${schema} to ${app}`);
      await tx.execute(
        sql`grant select, insert, update, delete on all tables in schema ${schema} to ${app}`,
      );
      await tx.execute(sql`grant usage, select on all sequences in schema ${schema} to ${app}`);
      await tx.execute(sql`grant execute on all functions in schema ${schema} to ${app}`);
    }
    for (const table of appendOnly) {
      await tx.execute(sql`revoke update, delete on ${sql.identifier(table)} from ${app}`);
    }
    // pg-boss's "Runtime roles" (GHSA-hv8m-hv26-jwwv). Migrating runs the commands stored in
    // `bam` as the owner, so the app's role only reads them. Of `version` it changes only the times
    // that an instance with `migrate: false` stamps: revoking UPDATE on the table revokes it on its
    // columns, so these are granted again after it, on every run.
    await tx.execute(sql`revoke insert, update, delete on pgboss.bam from ${app}`);
    await tx.execute(sql`revoke insert, update, delete on pgboss.version from ${app}`);
    await tx.execute(
      sql`grant update (cron_on, flow_on, reindex_on, monitor_backoff_on) on pgboss.version to ${app}`,
    );
  });
}
