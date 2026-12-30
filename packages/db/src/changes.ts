import { sql } from 'drizzle-orm';
import pg from 'pg';
import type { Transaction } from './connection';

/** The PostgreSQL channel every change that open pages follow is announced on (ADR-0019 §2). */
export const changesChannel = 'household_changes';

/**
 * What changed in a household, for its open pages to load again (ADR-0019 §1, clarification): a
 * task done, approved or undone, the published plan, a draft, which only heads hear of, or the
 * household's settings.
 */
export type ChangeType = (typeof changeTypes)[number];
const changeTypes = ['completion', 'plan', 'draft', 'household'] as const;

/**
 * Announces a change to the open pages of the household transaction `tx` is in, on every web
 * instance, once it commits and only then (ADR-0019 §2, CODE-15). It names the household, what kind
 * of thing changed, and `by`, the member whose action it was, if any, so that nothing is announced
 * to them as someone else's; that never goes to a browser. Nothing else goes in: the pages load
 * again through the guard.
 */
export async function announceChange(tx: Transaction, type: ChangeType, by?: string) {
  await tx.execute(sql`
    select pg_notify(${changesChannel}, json_build_object(
      'household', current_setting('householdr.household_id'),
      'type', ${type}::text,
      'by', ${by ?? null}::text
    )::text)`);
}

/** A change as every web instance hears it. */
export interface Change {
  household: string;
  type: ChangeType;
  /** The member whose action it was; null for the worker's. */
  by: string | null;
}

const uuid = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/;
const isUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

/** The change `payload` announces, or null when it is anything else, as anyone can write to a channel. */
function changeIn(payload: string): Change | null {
  let found: unknown;
  try {
    found = JSON.parse(payload);
  } catch {
    return null;
  }
  const { household, type, by } = (found ?? {}) as Record<string, unknown>;
  const known = changeTypes.find((each) => each === type);
  if (!known || !isUuid(household) || !(by === null || isUuid(by))) return null;
  return { household, type: known, by };
}

/** How long after losing its connection the listener tries again, in milliseconds. */
const listenAgainAfter = 1000;

/**
 * Listens for the changes announced on the database at `url`, on one connection of its own, outside
 * the pool (ADR-0019 §2). When that connection breaks, as when PostgreSQL restarts, it tells
 * `onLost` and opens another until it listens again; `onLost` hears of every try that fails too.
 * What was announced meanwhile is gone, so whoever follows changes has to start afresh.
 */
export function listenForChanges(
  url: string,
  { onChange, onLost }: { onChange: (change: Change) => void; onLost: (error: Error) => void },
) {
  let client: pg.Client | undefined;
  let again: NodeJS.Timeout | undefined;
  let closed = false;
  let listening = false;
  let ready = Promise.withResolvers<undefined>();
  const open = async () => {
    const opened = new pg.Client({
      connectionString: url,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
      // So a connection that is silently gone is found out within minutes, not hours.
      keepAliveInitialDelayMillis: 10_000,
    });
    client = opened;
    let lost = false;
    const lose = (error: Error) => {
      if (lost || closed) return;
      lost = true;
      if (listening) ready = Promise.withResolvers();
      listening = false;
      onLost(error);
      void opened.end();
      again = setTimeout(() => void open(), listenAgainAfter);
    };
    opened.on('error', lose);
    opened.on('end', () => {
      lose(new Error('The connection that listens for changes ended.'));
    });
    opened.on('notification', ({ payload = '' }) => {
      const change = changeIn(payload);
      if (change) onChange(change);
    });
    try {
      await opened.connect();
      await opened.query(`listen ${changesChannel}`);
      listening = true;
      ready.resolve(undefined);
    } catch (error) {
      lose(error instanceof Error ? error : new Error(String(error)));
    }
  };
  void open();
  return {
    /** Once it listens, or listens again. */
    ready: () => ready.promise,
    close: async () => {
      closed = true;
      clearTimeout(again);
      await client?.end();
    },
  };
}
