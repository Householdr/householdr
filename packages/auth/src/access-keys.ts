import { createHash, randomBytes } from 'node:crypto';
import { isChildAnywhere, recoveryWait, utcDay, type RecoveryWaits } from '@householdr/application';
import {
  accessKeys,
  accessKeysSeen,
  accountSuspended,
  connections,
  countAllowed,
  refusedBy,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, not, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { queueAccountEmail } from './account-emails';
import type { CounterKey } from './counter-keys';
import { holdAccount, whileSignedIn } from './holds';
import { signedInRecently } from './passkeys';
import type { Session, SessionsContext } from './sessions';

// Access keys: secrets someone makes for their own tools, which reach their own tasks and nothing else
// (ADR-0025 §2). A key is no way into the account: it makes no session.

/** How many keys an account can have at once (ADR-0025 §2). */
export const maxAccessKeys = 5;

/** For how many seconds a renewal that comes twice gets the same answer (ADR-0053 §4). */
export const repeatedFor = 30;

/** How many requests a key can make in an hour, for the API and MCP together (ADR-0025 §4). */
const requestsAnHour = 300;

/** A random secret, as a key's, a code's or a token's (SEC-7). */
export const newSecret = () => randomBytes(32).toString('base64url');

/** What is stored of one. */
export const hashOf = (secret: string) => createHash('sha256').update(secret).digest('base64url');

/**
 * Whether a key still works: for a year from the day it was made (ADR-0025 §2). A connection with an
 * assistant that didn't use its code in time doesn't (ADR-0053 §4).
 */
export const accessKeyWorks = (clock: SessionsContext['clock']) =>
  sql<boolean>`(${accessKeys.madeOn} + interval '1 year' > ${utcDay(clock)}::date
    and (${accessKeys.codeUntil} is null or ${accessKeys.codeUntil} > ${clock.now().toString()}::timestamptz))`;

/** A key, or a connection with an assistant (ADR-0053 §1), as the security page lists it. */
export interface AccessKey {
  id: string;
  name: string;
  /** The assistant's id, for a connection. */
  assistant: string | null;
  /** Whether it may mark tasks done and undo that, besides reading them. */
  mayMark: boolean;
  madeOn: Temporal.PlainDate;
  /** The last day it works. */
  until: Temporal.PlainDate;
}

const shown = ({ madeOn, ...key }: Omit<AccessKey, 'madeOn' | 'until'> & { madeOn: string }) => {
  const day = Temporal.PlainDate.from(madeOn);
  return { ...key, madeOn: day, until: day.add({ years: 1 }).subtract({ days: 1 }) };
};

const listed = {
  id: accessKeys.id,
  name: accessKeys.name,
  assistant: accessKeys.assistant,
  mayMark: accessKeys.mayMark,
  madeOn: accessKeys.madeOn,
};

/** The account's keys that work, oldest first; null for a child, who has none (ADR-0025 §3). */
export async function accessKeysOf(
  context: SessionsContext,
  { accountId }: Session,
): Promise<AccessKey[] | null> {
  if (await isChildAnywhere(context.db, accountId)) return null;
  const keys = await context.db
    .select(listed)
    .from(accessKeys)
    .where(and(eq(accessKeys.accountId, accountId), accessKeyWorks(context.clock)))
    .orderBy(asc(accessKeys.madeOn), asc(accessKeys.name), asc(accessKeys.id));
  return keys.map(shown);
}

const newKey = v.object({
  name: v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(50)),
  mayMark: v.boolean(),
});

type MakeAccessKeyResult =
  /** Its secret, to show this once: only its hash is stored. */
  | { ok: true; secret: string }
  /** No name, or a longer one than 50 characters. */
  | { ok: false; error: 'invalid' }
  /** A child's account (ADR-0025 §3). */
  | { ok: false; error: 'not-allowed' }
  /** The sign-in isn't recent, or ended: they confirm it is them first (ADR-0010 §6). */
  | { ok: false; error: 'not-recent' }
  | RecoveryWaits
  /** The account has as many as it can (ADR-0025 §2). */
  | { ok: false; error: 'too-many' }
  /** The account made too many in a short time (SEC-9). */
  | { ok: false; error: 'later' };

export type NewAccessKeyContext = SessionsContext & { queue: JobQueue; counterKey: CounterKey };

/** How many keys and connections an account can make: 3 in an hour and 12 a day (SEC-9). */
export const newKeyAllowances = ({ counterKey }: NewAccessKeyContext, accountId: string) =>
  [
    { key: counterKey('access-keys:hour', accountId), max: 3, hours: 1 },
    { key: counterKey('access-keys:day', accountId), max: 12, hours: 24 },
  ].map(({ hours, ...limit }) => ({ ...limit, window: Temporal.Duration.from({ hours }) }));

/**
 * Makes a key for one of the account's own tools, and e-mails its holder that one was made
 * (ADR-0025 §2). As with the address of a calendar, the session has to stand until the key is there,
 * and an account makes at most 3 in an hour and 12 a day.
 */
export async function makeAccessKey(
  context: NewAccessKeyContext,
  session: Session,
  input: unknown,
): Promise<MakeAccessKeyResult> {
  const { db, clock, queue } = context;
  const { accountId } = session;
  const parsed = v.safeParse(newKey, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (await isChildAnywhere(db, accountId)) return { ok: false, error: 'not-allowed' };
  if (await recoveryWait(context, accountId)) return { ok: false, error: 'recovery-wait' };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'not-recent' };
  const secret = newSecret();
  const today = utcDay(clock);
  const result = await whileSignedIn(context, session, async (tx, hold) => {
    // Whatever ends the keys, or the sessions, comes before or after; so does another key.
    await holdAccount(tx, accountId);
    await hold();
    const has = await tx.$count(
      accessKeys,
      and(eq(accessKeys.accountId, accountId), accessKeyWorks(clock)),
    );
    if (has >= maxAccessKeys) return { ok: false, error: 'too-many' } as const;
    if (!(await countAllowed(tx, newKeyAllowances(context, accountId), clock.now()))) {
      return { ok: false, error: 'later' } as const;
    }
    await tx
      .insert(accessKeys)
      .values({ ...parsed.output, accountId, secretHash: hashOf(secret), madeOn: today });
    await queueAccountEmail(tx, queue, accountId, 'access-key-made');
    return { ok: true, secret } as const;
  });
  if (!result.ok && result.error === 'factor') return { ok: false, error: 'not-recent' };
  return result;
}

const keyToEnd = v.object({ key: v.pipe(v.string(), v.uuid()) });

/** Ends one of the account's keys, or a connection, whose name it gives (ADR-0025 §2, ADR-0053 §1). */
export async function endAccessKey(
  { db }: SessionsContext,
  { accountId }: Session,
  input: unknown,
): Promise<{ ok: true; connection: string | null } | { ok: false; error: 'not-found' }> {
  const parsed = v.safeParse(keyToEnd, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const [ended] = await db
    .delete(accessKeys)
    .where(and(eq(accessKeys.id, parsed.output.key), eq(accessKeys.accountId, accountId)))
    .returning({ name: accessKeys.name, assistant: accessKeys.assistant });
  if (!ended) return { ok: false, error: 'not-found' };
  return { ok: true, connection: ended.assistant === null ? null : ended.name };
}

/** The keys that weren't seen on the device of `session` yet, which its pages tell of (§2). */
export async function unseenAccessKeys(
  { db, clock }: SessionsContext,
  { id, accountId }: Session,
): Promise<AccessKey[]> {
  const keys = await db
    .select(listed)
    .from(accessKeys)
    .leftJoin(
      accessKeysSeen,
      and(eq(accessKeysSeen.keyId, accessKeys.id), eq(accessKeysSeen.sessionId, id)),
    )
    .where(
      and(eq(accessKeys.accountId, accountId), accessKeyWorks(clock), isNull(accessKeysSeen.keyId)),
    )
    .orderBy(asc(accessKeys.madeOn), asc(accessKeys.name), asc(accessKeys.id));
  return keys.map(shown);
}

/** What refuses that a key was seen when the key, or the session, isn't there any more. */
const gone = [
  'access_keys_seen_key_id_access_keys_id_fk',
  'access_keys_seen_session_id_sessions_id_fk',
];

const keysSeen = v.object({
  keys: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.maxLength(maxAccessKeys)),
});

/**
 * Keeps that these keys were seen on the device of `session`, so it doesn't tell of them again: those
 * its page named, as another may have been made since.
 */
export async function seeAccessKeys(
  { db }: SessionsContext,
  { id, accountId }: Session,
  input: unknown,
): Promise<{ ok: true } | { ok: false; error: 'invalid' }> {
  const parsed = v.safeParse(keysSeen, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  try {
    await db
      .insert(accessKeysSeen)
      .select(
        db
          .select({ keyId: accessKeys.id, sessionId: sql<string>`${id}::uuid`.as('session_id') })
          .from(accessKeys)
          .where(
            and(eq(accessKeys.accountId, accountId), inArray(accessKeys.id, parsed.output.keys)),
          ),
      )
      .onConflictDoNothing();
  } catch (error) {
    // A key, or the session, ended just then: there is nothing left to have seen, or nobody to tell.
    if (!gone.some((constraint) => refusedBy(error, constraint))) throw error;
  }
  return { ok: true };
}

/** Whose key a request has, and what it may do. */
export interface KeyHolder {
  accountId: string;
  mayMark: boolean;
}

type AccessKeyResult =
  | ({ ok: true } & KeyHolder)
  /** None, or one that ended, never was, or is of someone suspended or not an adult (§3, §4). */
  | { ok: false; error: 'unknown' }
  /** The key made too many requests in an hour (§4). */
  | { ok: false; error: 'limit' };

/** The header a tool sends its key in; the scheme in any case, as HTTP has it. */
const bearer = /^Bearer ([\w-]{43})$/i;

/**
 * Whose key is in a request's `Authorization` header (ADR-0025 §4). It counts the request. Using a key
 * isn't using the account. With `connections`, a token of a connection with an assistant counts too,
 * which only the MCP server takes (ADR-0053 §1).
 */
export async function accessKeyHolder(
  { db, clock, counterKey }: SessionsContext & { counterKey: CounterKey },
  authorization: string | null,
  { connections: orConnection = false } = {},
): Promise<AccessKeyResult> {
  const secret = bearer.exec(authorization ?? '')?.[1];
  if (!secret) return { ok: false, error: 'unknown' };
  const found = {
    id: accessKeys.id,
    accountId: accessKeys.accountId,
    mayMark: accessKeys.mayMark,
  };
  const usable = and(accessKeyWorks(clock), not(accountSuspended(accessKeys.accountId)));
  let [key] = await db
    .select(found)
    .from(accessKeys)
    .where(and(eq(accessKeys.secretHash, hashOf(secret)), usable));
  if (!key && orConnection) {
    const now = new Date(clock.now().epochMilliseconds);
    [key] = await db
      .select(found)
      .from(connections)
      .innerJoin(accessKeys, eq(accessKeys.id, connections.keyId))
      .where(
        and(eq(connections.tokenHash, hashOf(secret)), gt(connections.tokenUntil, now), usable),
      );
  }
  // A child has none, whatever their other households (§3).
  if (!key || (await isChildAnywhere(db, key.accountId))) return { ok: false, error: 'unknown' };
  const allowance = {
    key: counterKey('access-key-requests:hour', key.id),
    max: requestsAnHour,
    window: Temporal.Duration.from({ hours: 1 }),
  };
  const allowed = await db.transaction((tx) => countAllowed(tx, [allowance], clock.now()));
  if (!allowed) return { ok: false, error: 'limit' };
  return { ok: true, accountId: key.accountId, mayMark: key.mayMark };
}

/**
 * Whether the last answer a connection got is older than a repeat still gets, 30 seconds (ADR-0053 §4).
 */
export const answerIsOld = (clock: SessionsContext['clock']) =>
  lte(
    connections.renewedAt,
    new Date(clock.now().subtract({ seconds: repeatedFor }).epochMilliseconds),
  );

/**
 * Deletes the keys whose year is over, and returns how many (ADR-0025 §2). That includes connections
 * whose code wasn't used in time, and it forgets old answers to the others, which `tidyConnection` does
 * sooner if all goes well (ADR-0053 §4).
 */
export async function deleteExpiredAccessKeys({
  db,
  clock,
}: SessionsContext & { db: Database }): Promise<number> {
  const { rowCount } = await db.delete(accessKeys).where(not(accessKeyWorks(clock)));
  await db
    .update(connections)
    .set({ answer: null })
    .where(and(isNotNull(connections.answer), answerIsOld(clock)));
  return rowCount ?? 0;
}
