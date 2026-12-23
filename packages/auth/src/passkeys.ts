import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mayRemoveAccountPasskey } from '@householdr/application';
import { accounts, passkeys, sessions, verifications, type Transaction } from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { and, eq, like } from 'drizzle-orm';
import * as v from 'valibot';
import { accountAddress } from './account';
import { queueAccountEmail } from './account-emails';
import { recentSignIn } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { deviceOf } from './device';
import { checkFactor, signInAgain, type Factor, type FactorFailure } from './factor';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';
import type { Client } from './sign-in';
import { appCode } from './two-factor-sign-in';

/** What adding and removing passkeys needs from the app: signing in, and the job queue. */
export type PasskeysContext = Omit<PasswordResetContext, 'checkBreach'>;

/**
 * Holds the account's row until the transaction `tx` ends, and says whether its TOTP is on. Every
 * change that can take away a second factor holds it first and checks in the same transaction, so
 * two at once wait for each other: removing a head's passkey and turning their TOTP off together
 * can't leave them with neither (ADR-0010 §3).
 *
 * A transaction that also locks the account's passkeys or two-factor holds the account first. An
 * account e-mail locks it too, through its foreign key, so one that queues it last would otherwise
 * lock the two the other way round, and wait in a circle with one that holds the account.
 */
export async function holdAccount(tx: Transaction, accountId: string) {
  const [account] = await tx
    .select({ totp: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .for('update');
  if (!account) throw new Error('A session without an account.');
  return account;
}

/** A passkey of the account, as the security page lists it (ADR-0010 §2). */
interface Passkey {
  id: string;
  /** The browser and operating system it was added on, by name; null when unknown. */
  browser: string | null;
  system: string | null;
  addedAt: Temporal.Instant;
}

/** The account's passkeys, the most recently added first. */
export async function accountPasskeys(
  context: Pick<PasskeysContext, 'db'>,
  session: Session,
): Promise<Passkey[]> {
  const rows = await context.db
    .select({
      id: passkeys.id,
      browser: passkeys.browser,
      system: passkeys.system,
      createdAt: passkeys.createdAt,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, session.accountId));
  return rows
    .map(({ createdAt, ...row }) => ({
      ...row,
      addedAt: Temporal.Instant.fromEpochMilliseconds(createdAt.getTime()),
    }))
    .sort((a, b) => Temporal.Instant.compare(b.addedAt, a.addedAt));
}

/**
 * Whether the session was signed in to recently enough for what asks for that, such as removing a
 * member; if not, the person confirms it is them first (ADR-0010 §6).
 */
export async function signedInRecently(
  context: Pick<PasskeysContext, 'db' | 'clock'>,
  session: Session,
): Promise<boolean> {
  const [row] = await context.db
    .select({ createdAt: sessions.createdAt })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  if (!row) return false;
  const signedInAt = Temporal.Instant.fromEpochMilliseconds(row.createdAt.getTime());
  return Temporal.Duration.compare(context.clock.now().since(signedInAt), recentSignIn) < 0;
}

type ConfirmResult =
  /** Confirmed: the cookie of the new session that replaced this one. */
  | { ok: true; cookies: Cookie[] }
  | { ok: false; error: 'incorrect' }
  /** The password was right, but the code from the app is wrong or missing. */
  | { ok: false; error: 'incorrect-code' }
  /** Turned away unchecked, after repeated failures (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/**
 * Confirms it is still the person signed in to `session`, with their password, and a code from
 * their authenticator app if they have two-factor on: a new sign-in replaces the session, so it is
 * recent again (ADR-0010 §6). Failures count as sign-in failures do (§2, clarification).
 */
export async function confirmWithPassword(
  context: PasskeysContext,
  session: Session,
  input: { password?: unknown; code?: unknown },
  client: Client,
): Promise<ConfirmResult> {
  const code = v.safeParse(appCode, input.code);
  const fromApp = code.success ? { code: code.output } : null;
  const signedIn = await signInAgain(context, session, input.password, fromApp, client);
  if (!signedIn.ok) return signedIn;
  await context.db.delete(sessions).where(eq(sessions.id, session.id));
  return { ok: true, cookies: signedIn.cookies };
}

/** How long after confirming it's you the browser can start making the passkey (ADR-0028 §3). */
const startingLifetime = Temporal.Duration.from({ minutes: 5 });

/**
 * How long the browser then has to make it: as long as the library's challenge for it lasts. A
 * passkey started in time is taken until then, as the device would otherwise keep one that the
 * account doesn't know. Both count from the factor, so asking for another challenge extends nothing.
 */
const makingLifetime = Temporal.Duration.from({ minutes: 5 });

/** How the library's table knows that a session confirmed adding a passkey: by it, hashed. */
const addingId = (session: Session) => `add-passkey:${session.id}`;

/** What every confirmation to add a passkey to the account holds first, to find them all by. */
const addingValue = (accountId: string) => `add-passkey ${accountId} `;

/** A token as the table keeps it: only its hash (SEC-7). */
const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** Whether `value`, of a stored confirmation, is of the session's account and of `token`. */
function confirmedWith(value: string, session: Session, token: string | undefined) {
  if (!token || token.length > 256) return false;
  const expected = Buffer.from(addingValue(session.accountId) + hashOf(token));
  const kept = Buffer.from(value);
  return kept.length === expected.length && timingSafeEqual(kept, expected);
}

/**
 * Confirms adding a passkey with one of the account's factors (ADR-0028 §3). The factor can't come
 * with the new passkey: the browser makes it in a step of its own, and a passkey's answer and the
 * new passkey's challenge share the library's cookie. So the factor gives a confirmation instead,
 * which only this session can use, in the browser that gave the factor, only to add one passkey,
 * started within five minutes; a newer one replaces it. The browser keeps its `token` in a cookie of
 * its own, and sends it with both steps.
 */
export async function confirmAddingPasskey(
  context: PasskeysContext,
  session: Session,
  factor: Factor,
): Promise<{ ok: true; token: string } | FactorFailure> {
  const checked = await checkFactor(context, session, 'add-passkey', factor);
  if (!checked.ok) return checked;
  const internal = await context.auth.$context;
  await internal.internalAdapter.deleteVerificationByIdentifier(addingId(session));
  // By the system's clock, which the library's clean-up and its use of the row go by.
  const expiresAt = Temporal.Now.instant().add(startingLifetime).add(makingLifetime);
  const token = randomBytes(32).toString('base64url');
  await internal.internalAdapter.createVerificationValue({
    identifier: addingId(session),
    value: addingValue(session.accountId) + hashOf(token),
    expiresAt: new Date(expiresAt.epochMilliseconds),
  });
  return { ok: true, token };
}

/** The session's confirmation to add a passkey, unused, if `token` is the one it was given with. */
async function addingConfirmation(
  context: Pick<PasskeysContext, 'auth'>,
  session: Session,
  token: string | undefined,
) {
  const internal = await context.auth.$context;
  const found = await internal.internalAdapter.findVerificationValue(addingId(session));
  return found && confirmedWith(found.value, session, token) ? found : null;
}

/** Whether the session confirmed adding a passkey with `token`, in time to start making it. */
async function addingConfirmed(
  context: Pick<PasskeysContext, 'auth'>,
  session: Session,
  token: string | undefined,
) {
  const found = await addingConfirmation(context, session, token);
  if (!found) return false;
  const expiresAt = Temporal.Instant.fromEpochMilliseconds(found.expiresAt.getTime());
  return Temporal.Instant.compare(Temporal.Now.instant(), expiresAt.subtract(makingLifetime)) < 0;
}

/**
 * Uses up the session's confirmation to add a passkey: whether there was one with `token`, in time.
 * One with another token stays, for the browser that has it.
 */
async function useAddingConfirmation(
  context: Pick<PasskeysContext, 'auth'>,
  session: Session,
  token: string | undefined,
) {
  if (!(await addingConfirmation(context, session, token))) return false;
  const internal = await context.auth.$context;
  const used = await internal.internalAdapter.consumeVerificationValue(addingId(session));
  // Looked at again: a newer one may have replaced it.
  return used !== null && confirmedWith(used.value, session, token);
}

/** Which rows of the library's table are confirmations to add a passkey to the account. */
export const addingConfirmationsOf = (accountId: string) =>
  like(verifications.value, `${addingValue(accountId)}%`);

type PasskeyOptionsResult =
  /** What the browser needs to make a passkey, and the cookie that keeps its challenge. */
  | { ok: true; options: unknown; cookies: Cookie[] }
  /** The session hasn't confirmed adding one, or not in the last five minutes (ADR-0028 §3). */
  | { ok: false; error: 'factor' };

/**
 * Starts adding a passkey to the account of the session the request `headers` carry, once the
 * session confirmed it (`confirmAddingPasskey`): a challenge for the browser to sign, which works
 * once and for five minutes. `token` is the confirmation's. The passkey is shown under the
 * account's e-mail address in the person's password manager.
 */
export async function passkeyOptions(
  context: Pick<PasskeysContext, 'auth' | 'db'>,
  session: Session,
  token: string | undefined,
  headers: Headers,
): Promise<PasskeyOptionsResult> {
  // Checked, not used up: a passkey the browser didn't make can be tried again.
  if (!(await addingConfirmed(context, session, token))) return { ok: false, error: 'factor' };
  const email = await accountAddress(context, session);
  const { headers: set, response } = await context.auth.api.generatePasskeyRegistrationOptions({
    headers,
    query: { name: email },
    returnHeaders: true,
  });
  return { ok: true, options: response, cookies: cookiesFrom(set) };
}

/** What the browser sends back once it has made a passkey: WebAuthn's JSON form (CODE-12). */
const newPasskey = v.object({ response: v.record(v.string(), v.unknown()) });

type AddPasskeyResult =
  | { ok: true }
  /** The session hasn't confirmed adding one, or used that up, or took too long (ADR-0028 §3). */
  | { ok: false; error: 'factor' }
  /** Not a passkey made for the challenge this session was given, or the challenge expired. */
  | { ok: false; error: 'failed' };

/**
 * Adds the passkey the browser made to the session's account, named after the device it was
 * added on, with the session's confirmation and its `token`, which it uses up (ADR-0028 §3), and
 * e-mails the member that a passkey was added (ADR-0010 §2, ADR-0014 §2).
 */
export async function addPasskey(
  context: PasskeysContext,
  session: Session,
  token: string | undefined,
  headers: Headers,
  input: unknown,
  client: Client,
): Promise<AddPasskeyResult> {
  const parsed = v.safeParse(newPasskey, input);
  if (!parsed.success) return { ok: false, error: 'failed' };
  // Used up whatever comes of it, as the passkey's challenge is.
  if (!(await useAddingConfirmation(context, session, token)))
    return { ok: false, error: 'factor' };
  let added: { id: string };
  try {
    added = await context.auth.api.verifyPasskeyRegistration({
      headers,
      body: { response: parsed.output.response },
    });
  } catch (error) {
    if (!isAPIError(error)) throw error;
    return { ok: false, error: 'failed' };
  }
  await context.db.transaction(async (tx) => {
    await holdAccount(tx, session.accountId);
    await tx
      .update(passkeys)
      .set(deviceOf(client.userAgent))
      .where(and(eq(passkeys.id, added.id), eq(passkeys.userId, session.accountId)));
    await queueAccountEmail(tx, context.queue, session.accountId, 'passkey-added');
  });
  return { ok: true };
}

/** What the form to remove a passkey sends (CODE-12). */
const passkeyToRemove = v.object({ passkey: v.pipe(v.string(), v.uuid()) });

type RemovePasskeyResult =
  | { ok: true }
  | FactorFailure
  /** Not a passkey of this account, or one already removed. */
  | { ok: false; error: 'not-found' }
  /**
   * A head would be left with neither another passkey nor a password with TOTP, so keeps it, to
   * keep two factors (ADR-0010 §3, clarification).
   */
  | { ok: false; error: 'head' };

/**
 * Removes one of the account's passkeys, with one of its factors (ADR-0028 §3), and e-mails the
 * member that it was removed, in the same transaction (ADR-0010 §2, ADR-0014 §7). A head is refused
 * the passkey that is their last two factors (§3).
 */
export async function removePasskey(
  context: PasskeysContext,
  session: Session,
  input: unknown,
  factor: Factor,
): Promise<RemovePasskeyResult> {
  const parsed = v.safeParse(passkeyToRemove, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const checked = await checkFactor(context, session, 'remove-passkey', factor);
  if (!checked.ok) return checked;
  return context.db.transaction(async (tx) => {
    await holdAccount(tx, session.accountId);
    if (!(await mayRemoveAccountPasskey(session.accountId, parsed.output.passkey, tx))) {
      return { ok: false, error: 'head' } as const;
    }
    const removed = await tx
      .delete(passkeys)
      .where(and(eq(passkeys.id, parsed.output.passkey), eq(passkeys.userId, session.accountId)))
      .returning({ id: passkeys.id });
    if (removed.length === 0) return { ok: false, error: 'not-found' } as const;
    await queueAccountEmail(tx, context.queue, session.accountId, 'passkey-removed');
    return { ok: true } as const;
  });
}
