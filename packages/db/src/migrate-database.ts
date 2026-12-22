// The migrate service: brings the database up to date and exits, before each release's web app and
// worker start (ADR-0008 §9, §13, ADR-0021 §5). Built into `build/migrate-database.js`, which finds
// the migrations in `../migrations`, as `migrate` does from its source.
import pg from 'pg';
import { database } from './connection';
import { migrate } from './migrate';

type Environment = Record<string, string | undefined>;

/**
 * The advisory lock a migrate run holds, so that two runs at once, such as a job started twice,
 * take turns instead of applying the same migrations twice (CODE-16). Any number of our own;
 * pg-boss's locks are hashes of its schema's name.
 */
const migrating = 7_302_026_122;

/** The role `client` connects as, however it is named: in the URL, or by an option such as `role`. */
async function roleOf(client: pg.Client) {
  const { rows } = await client.query<{ role: string }>('select current_user as role');
  const [row] = rows;
  if (!row) throw new Error('The database named no current user.');
  return row.role;
}

/** Connects to `url` for the length of `work`. */
async function connected<T>(url: string, work: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    // Ending the session also releases any advisory lock it holds.
    await client.end();
  }
}

/**
 * Runs the migrations as the owner at `MIGRATION_DATABASE_URL`, and lets the role the app and the
 * worker connect as, at `DATABASE_URL`, read and write the data (.env.example). Migrations that
 * ran before are skipped. Refuses a `DATABASE_URL` that connects as the owner or a member of it,
 * before migrating: the owner would revoke its own rights to change the append-only tables, and
 * setting the right URL afterwards wouldn't give them back (ADR-0008 §9, clarification).
 */
export async function migrateDatabase(env: Environment) {
  const setting = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`Set ${name} (.env.example).`);
    return value;
  };
  const ownerUrl = setting('MIGRATION_DATABASE_URL');
  const appUrl = setting('DATABASE_URL');
  const appRole = await connected(appUrl, roleOf);
  await connected(ownerUrl, async (lock) => {
    const owner = await roleOf(lock);
    const { rows } = await lock.query<{ acts: boolean }>(
      "select pg_has_role($1, current_user, 'usage') as acts",
      [appRole],
    );
    if (rows[0]?.acts !== false) {
      throw new Error(
        `DATABASE_URL connects as ${appRole}, which is or acts as ${owner}, the owner ` +
          'MIGRATION_DATABASE_URL runs the migrations as. Give the app a role of its own ' +
          '(.env.example).',
      );
    }
    await lock.query('select pg_advisory_lock($1)', [migrating]);
    const pool = new pg.Pool({ connectionString: ownerUrl });
    try {
      await migrate(database(pool), appRole);
    } finally {
      await pool.end();
    }
  });
}

if (import.meta.main) {
  await migrateDatabase(process.env);
  // One line on stdout, as the other services log (ADR-0008 §13).
  const line = { time: new Date().toISOString(), level: 'info', event: 'migrate.done' };
  process.stdout.write(`${JSON.stringify(line)}\n`);
}
