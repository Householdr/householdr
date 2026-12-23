import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema> & { $client: pg.Pool };
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** How long a query or a transaction waits for a connection, in milliseconds. */
const connectionWait = 10_000;

/** What the pool says when that wait is over: for one in use, and for a new one that never opens. */
const waitedTooLong = [
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
];

/** `error`, with a code for the log and the jobs if it is the pool's own that the wait is over. */
const coded = (error: unknown) =>
  error instanceof Error && waitedTooLong.includes(error.message)
    ? Object.assign(new Error(error.message), { code: 'ETIMEDOUT' })
    : error;

/** A pool whose error for whoever waited too long has a code, which the driver doesn't give it. */
class Pool extends pg.Pool {
  override connect(): Promise<pg.PoolClient>;
  override connect(callback: Parameters<pg.Pool['connect']>[0]): void;
  override connect(callback?: Parameters<pg.Pool['connect']>[0]) {
    if (!callback) {
      return super.connect().catch((error: unknown) => {
        throw coded(error);
      });
    }
    super.connect((error, client, release) => {
      callback(coded(error) as Error | undefined, client, release);
    });
    return undefined;
  }
}

/**
 * A pool of connections to `url`, and a way to close it. Refuses a role that row-level security
 * doesn't bind (ADR-0008 §9). A connection that breaks outside a query, as when PostgreSQL restarts,
 * goes to `onError`: without a listener, it would end the process. The pool drops that connection by
 * itself, and the next query gets a new one. Whoever waits too long for a connection, as when all are
 * in use, gets an error, `ETIMEDOUT`, instead of waiting for ever.
 */
export async function connect(url: string, onError: (error: Error) => void) {
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: connectionWait,
  });
  // The pool reports only the connections nobody uses; a transaction's can break between its queries.
  pool.on('error', onError);
  pool.on('acquire', (client) => client.on('error', onError));
  pool.on('release', (_, client) => client.off('error', onError));
  try {
    await refuseBypass(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return { db: database(pool), close: () => pool.end() };
}

/** The schema's queries over `pool`, with camelCase fields as snake_case columns. */
export function database(pool: pg.Pool): Database {
  return drizzle(pool, { schema, casing: 'snake_case' });
}

/**
 * Throws if `pool` connects as a role that row-level security doesn't bind: a superuser, a role with
 * BYPASSRLS, or the owner of the tables, which runs the migrations; one household could otherwise
 * see another's rows (ADR-0008 §9, clarification).
 */
export async function refuseBypass(pool: pg.Pool) {
  const { rows } = await pool.query<{ role: string; bypasses: boolean; owns: boolean }>(`
    select rolname as role, rolsuper or rolbypassrls as bypasses,
      exists (
        select from pg_tables
        where schemaname in ('public', 'auth') and pg_has_role(current_user, tableowner, 'usage')
      ) as owns
    from pg_roles where rolname = current_user`);
  const [current] = rows;
  if (!current || current.bypasses) {
    throw new Error(
      `The database role ${current?.role ?? '(unknown)'} bypasses row-level security. Connect as a ` +
        'role without superuser or BYPASSRLS rights (ADR-0008 §9).',
    );
  }
  if (current.owns) {
    throw new Error(
      `The database role ${current.role} owns the tables, so row-level security doesn't bind it. ` +
        'Connect as the role that only reads and writes data; the owner runs the migrations ' +
        '(ADR-0008 §9, clarification).',
    );
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The household the transaction `tx` is in, or an empty string if it is in none. */
async function currentHousehold(tx: Transaction) {
  const { rows } = await tx.execute<{ id: string | null }>(
    sql`select current_setting('householdr.household_id', true) as id`,
  );
  return rows[0]?.id ?? '';
}

/**
 * Runs `work` in one transaction that sees and changes only `householdId`'s rows: row-level security
 * keys on a setting that lasts for this transaction only (ADR-0008 §9, CODE-17). Outside it, the
 * household tables show and accept nothing. Given a transaction, `work` joins it, and the transaction
 * goes on in the household it had before, if any.
 */
export async function inHousehold<T>(
  db: Database | Transaction,
  householdId: string,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  if (!uuid.test(householdId)) throw new RangeError(`Not a household id: ${householdId}`);
  const setTo = (tx: Transaction, id: string) =>
    tx.execute(sql`select set_config('householdr.household_id', ${id}, true)`);
  // Only a transaction can be rolled back, and only one can have a household already.
  const before = 'rollback' in db ? await currentHousehold(db) : null;
  return db.transaction(async (tx) => {
    await setTo(tx, householdId);
    const result = await work(tx);
    // When `work` fails, rolling back restores the setting.
    if (before !== null) await setTo(tx, before);
    return result;
  });
}
