// The migrate service: brings the database up to date and exits, before each release's web app and
// worker start (ADR-0008 §9, §13, ADR-0021 §5). Built into `build/migrate-database.js`, which finds
// the migrations in `../migrations`, as `migrate` does from its source.
import pg from 'pg';
import { database } from './connection';
import { migrate } from './migrate';

type Environment = Record<string, string | undefined>;

/** The role `url` connects as, however it is named: in the URL, or by an option such as `role`. */
async function roleOf(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ role: string }>('select current_user as role');
    const [row] = rows;
    if (!row) throw new Error('The database named no current user.');
    return row.role;
  } finally {
    await client.end();
  }
}

/**
 * Runs the migrations as the owner at `MIGRATION_DATABASE_URL`, and lets the role the app and the
 * worker connect as, at `DATABASE_URL`, read and write the data (.env.example). Migrations that
 * ran before are skipped.
 */
export async function migrateDatabase(env: Environment) {
  const [ownerUrl, appUrl] = ['MIGRATION_DATABASE_URL', 'DATABASE_URL'].map((name) => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name} (.env.example).`);
    return value;
  }) as [string, string];
  const appRole = await roleOf(appUrl);
  const pool = new pg.Pool({ connectionString: ownerUrl });
  try {
    await migrate(database(pool), appRole);
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  await migrateDatabase(process.env);
  // One line on stdout, as the other services log (ADR-0008 §13).
  const line = { time: new Date().toISOString(), level: 'info', event: 'migrate.done' };
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
