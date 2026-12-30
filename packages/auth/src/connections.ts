import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { isChildAnywhere, recoveryWait, utcDay, type RecoveryWaits } from '@householdr/application';
import {
  accessKeys,
  connections,
  countAllowed,
  isSuspended,
  queueJob,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, isNotNull, lte, sql } from 'drizzle-orm';
import * as v from 'valibot';
import {
  accessKeyWorks,
  answerIsOld,
  hashOf,
  maxAccessKeys,
  newKeyAllowances,
  newSecret,
  repeatedFor,
  type NewAccessKeyContext,
} from './access-keys';
import { origin, queueAccountEmail } from './account-emails';
import { assistantWith, type Assistant } from './assistants';
import {
  connectionResource,
  once,
  single,
  type AuthorizationRequest,
} from './authorization-request';
import type { CounterKey } from './counter-keys';
import { checkFactor, type Factor, type FactorFailure } from './factor';
import { holdAccount, whileSignedIn } from './holds';
import type { Session } from './sessions';
import type { SignInContext } from './sign-in';

// Connections with an AI assistant, made with "Allow" (ADR-0053 §1, §4): each is an access key whose
// secrets only the assistant gets. The rows of both go together, so whatever ends a key ends one too.

/** How long the code that "Allow" gives works, and a connection waits for it to be used. */
const codeLifetime = Temporal.Duration.from({ minutes: 1 });

/** How long an assistant's token works. */
const tokenLifetime = Temporal.Duration.from({ hours: 1 });

const asDate = (at: Temporal.Instant) => new Date(at.epochMilliseconds);

const choice = v.object({ mayMark: v.boolean() });

type AllowResult =
  /** The code for the assistant, which works once, for a minute. */
  | { ok: true; code: string }
  /** No choice of what it may do. */
  | { ok: false; error: 'invalid' }
  /** A child's account, which none can connect to (ADR-0025 §3). */
  | FactorFailure
  | RecoveryWaits
  /** The account has as many keys and connections as it can (ADR-0025 §2). */
  | { ok: false; error: 'too-many' }
  /** The account made too many in a short time (SEC-9). */
  | { ok: false; error: 'later' };

/**
 * Connects the assistant of `request`, which the caller read and checked, to the account of `session`
 * (ADR-0053 §3, §4), and e-mails its holder. It always takes a factor. A connection the assistant had
 * with the account ends.
 */
export async function allowAssistant(
  context: SignInContext & NewAccessKeyContext,
  session: Session,
  { assistant, challenge }: AuthorizationRequest,
  input: unknown,
  factor: Factor,
): Promise<AllowResult> {
  const { db, clock, queue } = context;
  const { accountId } = session;
  const parsed = v.safeParse(choice, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (await isChildAnywhere(db, accountId)) return { ok: false, error: 'not-allowed' };
  const checked = await checkFactor(context, session, 'assistant', factor);
  if (!checked.ok) return checked;
  const code = newSecret();
  const today = utcDay(clock);
  return whileSignedIn(context, session, async (tx, hold) => {
    // As with a key: whatever ends them, or the sessions, comes before or after; so does another.
    await holdAccount(tx, accountId);
    await hold();
    const others = and(
      eq(accessKeys.accountId, accountId),
      sql`${accessKeys.assistant} is distinct from ${assistant.id}`,
      accessKeyWorks(clock),
    );
    if ((await tx.$count(accessKeys, others)) >= maxAccessKeys) {
      return { ok: false, error: 'too-many' } as const;
    }
    if (!(await countAllowed(tx, newKeyAllowances(context, accountId), clock.now()))) {
      return { ok: false, error: 'later' } as const;
    }
    await tx
      .delete(accessKeys)
      .where(and(eq(accessKeys.accountId, accountId), eq(accessKeys.assistant, assistant.id)));
    const codeUntil = clock.now().add(codeLifetime);
    const [key] = await tx
      .insert(accessKeys)
      .values({
        ...{ accountId, name: assistant.name, assistant: assistant.id, madeOn: today },
        ...{ mayMark: parsed.output.mayMark, codeUntil: asDate(codeUntil) },
      })
      .returning({ id: accessKeys.id });
    if (!key) throw new Error('No connection was made.');
    await tx
      .insert(connections)
      .values({ keyId: key.id, codeHash: hashOf(code), codeChallenge: challenge });
    await queueJob(queue, tx, 'connection-tidy', key, codeUntil);
    await queueAccountEmail(tx, queue, accountId, 'assistant-connected');
    return { ok: true, code } as const;
  });
}

/** What an assistant's server asks tokens with, besides what its kind of request adds. */
const fields = [
  ...['grant_type', 'client_id', 'resource'],
  ...['code', 'code_verifier', 'redirect_uri', 'refresh_token'],
];

export type TokenError =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'invalid_target'
  | 'unsupported_grant_type';

type TokenResult =
  | { ok: true; token: string; renewalToken: string; seconds: number }
  /** Refused, with OAuth's own code for why (RFC 6749 §5.2, RFC 8707 §2). */
  | { ok: false; error: TokenError }
  /** The connection, or whoever has none, asked too often (ADR-0053 §5). */
  | { ok: false; error: 'limit' };

type TokenContext = Omit<NewAccessKeyContext, 'counterKey'> &
  Pick<SignInContext, 'auth'> & { counterKey: CounterKey };

/** How often one connection can ask: it renews once an hour, and may repeat a renewal. */
const asksAnHour = 60;

/** How often requests that belong to no connection are looked at, all together. */
const unknownAMinute = 300;

/** Whether one more request counted by `kind` and `value` is allowed (ADR-0053 §5, SEC-9). */
const counted = (
  { db, clock, counterKey }: TokenContext,
  kind: 'token-requests:hour' | 'unknown-token-requests:minute',
  value: string,
) => {
  const allowance = {
    key: counterKey(kind, value),
    ...(kind === 'token-requests:hour'
      ? { max: asksAnHour, window: Temporal.Duration.from({ hours: 1 }) }
      : { max: unknownAMinute, window: Temporal.Duration.from({ minutes: 1 }) }),
  };
  return db.transaction((tx) => countAllowed(tx, [allowance], clock.now()));
};

/** Refuses a request that belongs to no connection, which is counted with all others of those. */
async function refuse(context: TokenContext, error: TokenError): Promise<TokenResult> {
  const allowed = await counted(context, 'unknown-token-requests:minute', '');
  return { ok: false, error: allowed ? error : 'limit' };
}

/**
 * Gives an assistant's server the tokens it asks for with `form`: with the code of "Allow", or with a
 * renewal token (ADR-0053 §4). It changes the connection that is there and never makes one. A code or a
 * renewal token that was used already ends the connection.
 */
export async function giveTokens(
  context: TokenContext,
  form: URLSearchParams,
): Promise<TokenResult> {
  if (!once(form, fields)) return refuse(context, 'invalid_request');
  const assistant = assistantWith(single(form, 'client_id'));
  if (!assistant) return refuse(context, 'invalid_client');
  const resource = single(form, 'resource');
  if (resource !== null && resource !== connectionResource(origin(context.auth))) {
    return refuse(context, 'invalid_target');
  }
  switch (single(form, 'grant_type')) {
    case null:
      return refuse(context, 'invalid_request');
    case 'authorization_code':
      return exchange(context, assistant, form);
    case 'refresh_token':
      return renew(context, assistant, form);
    default:
      return refuse(context, 'unsupported_grant_type');
  }
}

/** Proofs that RFC 7636 §4.1 allows. */
const verifierForm = /^[\w.~-]{43,128}$/;

const same = (one: string, other: string) => {
  const [a, b] = [Buffer.from(one), Buffer.from(other)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The first tokens of a connection, for the code of "Allow" and the proof of who asked for it. */
async function exchange(
  context: TokenContext,
  assistant: Assistant,
  form: URLSearchParams,
): Promise<TokenResult> {
  const code = single(form, 'code');
  const verifier = single(form, 'code_verifier');
  if (!code || !verifier || !verifierForm.test(verifier)) return refuse(context, 'invalid_request');
  const which = eq(connections.codeHash, hashOf(code));
  const used = ({ codeChallenge }: Held) => codeChallenge === null;
  return ofConnection(context, which, used, async (tx, held) => {
    const returnTo = single(form, 'redirect_uri');
    const right =
      held.assistant === assistant.id &&
      // None once the code was used, also a moment ago; its minute goes with the connection's year.
      held.codeChallenge !== null &&
      same(hashOf(verifier), held.codeChallenge) &&
      (returnTo === null || returnTo === assistant.returnTo);
    // The code was used now, whoever used it, so the connection can't be finished any more.
    if (!right) return null;
    await tx.update(accessKeys).set({ codeUntil: null }).where(eq(accessKeys.id, held.id));
    const family = newSecret();
    const given = newTokens(context, family);
    await tx
      .update(connections)
      .set({ codeChallenge: null, familyHash: hashOf(family), ...given.stored })
      .where(eq(connections.keyId, held.id));
    return given.answer;
  });
}

/** A renewal token: what all of one connection start with, and what changes at each use. */
const renewalForm = /^([\w-]{43})[\w-]{43}$/;

/**
 * New tokens for a renewal token, which then no longer works. The same renewal again within 30 seconds
 * gets the same answer, as it may have been lost on its way, unless its renewal token was used.
 */
async function renew(
  context: TokenContext,
  assistant: Assistant,
  form: URLSearchParams,
): Promise<TokenResult> {
  const token = single(form, 'refresh_token');
  if (!token) return refuse(context, 'invalid_request');
  const family = renewalForm.exec(token)?.[1];
  if (!family) return refuse(context, 'invalid_grant');
  const which = eq(connections.familyHash, hashOf(family));
  const hash = hashOf(token);
  const now = context.clock.now();
  const old = (held: Held) => hash !== held.renewalHash && !canRepeat(held, hash, now);
  return ofConnection(context, which, old, async (tx, held) => {
    if (held.assistant !== assistant.id) return null;
    if (hash === held.renewalHash) {
      const given = newTokens(context, family);
      await tx
        .update(connections)
        .set({
          ...given.stored,
          previousHash: hash,
          renewedAt: asDate(now),
          answer: sealed(token, held.id, given.answer),
        })
        .where(eq(connections.keyId, held.id));
      await queueJob(
        context.queue,
        tx,
        'connection-tidy',
        { id: held.id },
        now.add({ seconds: repeatedFor }),
      );
      return given.answer;
    }
    if (held.answer === null || !canRepeat(held, hash, now)) return null;
    const kept = unsealed(token, held.id, held.answer);
    // It lasts no longer than it did.
    const left = ((held.tokenUntil?.getTime() ?? 0) - now.epochMilliseconds) / 1000;
    return { ...kept, seconds: Math.floor(left) };
  });
}

/** Whether the renewal token with `hash` may still ask for the last answer once more (§4). */
const canRepeat = (
  { previousHash, answer, renewedAt }: Held,
  hash: string,
  now: Temporal.Instant,
) =>
  hash === previousHash &&
  answer !== null &&
  renewedAt !== null &&
  now.epochMilliseconds - renewedAt.getTime() < repeatedFor * 1000;

type Tokens = Omit<Extract<TokenResult, { ok: true }>, 'ok'>;

/** New random tokens of the `family` of a connection, and what is stored of them. */
function newTokens({ clock }: TokenContext, family: string) {
  const answer: Tokens = {
    token: newSecret(),
    renewalToken: `${family}${newSecret()}`,
    seconds: tokenLifetime.total('seconds'),
  };
  const stored = {
    tokenHash: hashOf(answer.token),
    tokenUntil: asDate(clock.now().add(tokenLifetime)),
    renewalHash: hashOf(answer.renewalToken),
  };
  return { answer, stored };
}

const heldColumns = {
  id: accessKeys.id,
  accountId: accessKeys.accountId,
  assistant: accessKeys.assistant,
  codeChallenge: connections.codeChallenge,
  renewalHash: connections.renewalHash,
  previousHash: connections.previousHash,
  renewedAt: connections.renewedAt,
  tokenUntil: connections.tokenUntil,
  answer: connections.answer,
};
type Held = NonNullable<Awaited<ReturnType<typeof connectionBy>>>;

/** The connection found by `which`. */
async function connectionBy(db: Database | Transaction, which: ReturnType<typeof eq>) {
  const [connection] = await db
    .select(heldColumns)
    .from(accessKeys)
    .innerJoin(connections, eq(connections.keyId, accessKeys.id))
    .where(which);
  return connection;
}

/** Holds a connection until `tx` ends: its key first, as whatever ends keys does. */
async function hold(tx: Transaction, id: string) {
  await tx
    .select({ id: accessKeys.id })
    .from(accessKeys)
    .where(eq(accessKeys.id, id))
    .for('update');
  return connectionBy(tx, eq(accessKeys.id, id));
}

/**
 * Answers with the tokens that `give` returns for the connection found by `which`, which it holds. When
 * `give` returns none, the connection ends. Nothing is given, and nothing changes, while its account
 * can't use one: a child's, a suspended one, or one that waits after a recovery (§4). What `isOld` says
 * was replaced or used before always ends it, whatever the limit or the account: what is old stays so,
 * so this needs no hold, and the next such request belongs to no connection.
 */
async function ofConnection(
  context: TokenContext,
  which: ReturnType<typeof eq>,
  isOld: (found: Held) => boolean,
  give: (tx: Transaction, held: Held) => Promise<Tokens | null>,
): Promise<TokenResult> {
  const { db, clock } = context;
  const found = await connectionBy(db, which);
  if (!found) return refuse(context, 'invalid_grant');
  if (isOld(found)) {
    await db.delete(accessKeys).where(eq(accessKeys.id, found.id));
    return { ok: false, error: 'invalid_grant' };
  }
  if (!(await counted(context, 'token-requests:hour', found.id)))
    return { ok: false, error: 'limit' };
  const { accountId } = found;
  const refused =
    (await isChildAnywhere(db, accountId)) ||
    (await isSuspended(db, accountId)) ||
    (await recoveryWait({ db, clock }, accountId)) !== null;
  if (refused) return { ok: false, error: 'invalid_grant' };
  return db.transaction(async (tx) => {
    // It may have ended while this waited.
    const connection = await hold(tx, found.id);
    if (!connection) return { ok: false, error: 'invalid_grant' } as const;
    const [works] = await tx
      .select({ id: accessKeys.id })
      .from(accessKeys)
      .where(and(eq(accessKeys.id, found.id), accessKeyWorks(clock)));
    const tokens = works ? await give(tx, connection) : null;
    if (tokens) return { ok: true, ...tokens } as const;
    await tx.delete(accessKeys).where(eq(accessKeys.id, found.id));
    return { ok: false, error: 'invalid_grant' } as const;
  });
}

/** The key that only who has the renewal token `token` can make, for the answer to it. */
const sealingKey = (token: string, id: string) =>
  Buffer.from(hkdfSync('sha256', token, id, 'householdr connection answer', 32));

const nonceLength = 12;
const tagLength = 16;

/** `tokens` encrypted with the renewal token that asked for them (ADR-0053 §4). */
function sealed(token: string, id: string, tokens: Tokens): string {
  const nonce = randomBytes(nonceLength);
  const cipher = createCipheriv('aes-256-gcm', sealingKey(token, id), nonce);
  const text = Buffer.concat([cipher.update(JSON.stringify(tokens)), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), text]).toString('base64url');
}

const tokensForm = v.object({ token: v.string(), renewalToken: v.string(), seconds: v.number() });

function unsealed(token: string, id: string, answer: string): Tokens {
  const all = Buffer.from(answer, 'base64url');
  const nonce = all.subarray(0, nonceLength);
  const decipher = createDecipheriv('aes-256-gcm', sealingKey(token, id), nonce);
  decipher.setAuthTag(all.subarray(nonceLength, nonceLength + tagLength));
  const text = Buffer.concat([
    decipher.update(all.subarray(nonceLength + tagLength)),
    decipher.final(),
  ]);
  return v.parse(tokensForm, JSON.parse(text.toString()));
}

/**
 * Ends connection `id` if its code wasn't used in time, and forgets its last answer once a repeat no
 * longer gets it (ADR-0053 §4).
 */
export async function tidyConnection(
  { db, clock }: Pick<SignInContext, 'db' | 'clock'>,
  id: string,
) {
  const now = clock.now();
  await db
    .delete(accessKeys)
    .where(
      and(
        eq(accessKeys.id, id),
        isNotNull(accessKeys.codeUntil),
        lte(accessKeys.codeUntil, asDate(now)),
      ),
    );
  await db
    .update(connections)
    .set({ answer: null })
    .where(and(eq(connections.keyId, id), answerIsOld(clock)));
}
