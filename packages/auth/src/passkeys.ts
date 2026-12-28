import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mayRemoveAccountPasskey } from '@householdr/application';
import { accounts, passkeys, sessions, verifications } from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { and, eq, gt, like } from 'drizzle-orm';
import * as v from 'valibot';
import { accountLabel } from './account';
import { librarySettings, queueAccountEmail } from './account-emails';
import { createAuth, recentSignIn } from './auth';
import { setSinceRecovery } from './code-recovery';
import { cookiesFrom, type Cookie } from './cookies';
import { deviceOf } from './device';
import { checkFactor, signInAgain, type Factor, type FactorFailure } from './factor';
import { holdAccount, whileSignedIn } from './holds';
import { hashOf } from './links';
import type { PasswordResetContext } from './password-reset';
import { replaceSession, type Session } from './sessions';
import type { Client } from './sign-in';
import { appCode } from './two-factor-sign-in';

/** What adding and removing passkeys needs from the app: signing in, and the job queue. */
export type PasskeysContext = Omit<PasswordResetContext, 'checkBreach'>;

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
    .select({ createdAt: sessions.createdAt, approved: sessions.approved })
    .from(sessions)
    .where(eq(sessions.id, session.id));
  // Another device's approval started it, so the person hasn't shown yet that it is them (ADR-0010
  // §4, clarification). Confirming it puts a new session in its place.
  if (!row || row.approved) return false;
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
  if (!signedIn.ok && signedIn.error === 'last-code')
    throw new Error('Only the app’s codes are taken.');
  if (!signedIn.ok) return signedIn;
  await replaceSession(context, session, signedIn.cookies);
  return { ok: true, cookies: signedIn.cookies };
}

/**
 * Whether this device signed in to a managed account in the last 10 minutes, by a guardian's approval:
 * enough to add a passkey on it, or to ask to take the account over, as the child has no other factor
 * to give there (ADR-0010 §7, clarifications).
 */
export async function approvedByGuardian(
  { db, clock }: Pick<PasskeysContext, 'db' | 'clock'>,
  session: Session,
): Promise<boolean> {
  const since = clock.now().subtract(recentSignIn);
  const [found] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .innerJoin(accounts, eq(accounts.id, sessions.userId))
    .where(
      and(
        eq(sessions.id, session.id),
        eq(sessions.approved, true),
        eq(sessions.tapped, false),
        gt(sessions.createdAt, new Date(since.epochMilliseconds)),
        accounts.managed,
      ),
    );
  return found !== undefined;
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
const addingId = (session: Pick<Session, 'id'>) => `add-passkey:${session.id}`;

/** What every confirmation to add a passkey to the account holds first, to find them all by. */
const addingValue = (accountId: string) => `add-passkey ${accountId} `;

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
 * its own, and sends it with both steps. On a child's device that a guardian's approval signed in
 * just now, that approval is the factor (ADR-0010 §7, clarification).
 */
export async function confirmAddingPasskey(
  context: PasskeysContext,
  session: Session,
  factor: Factor,
): Promise<{ ok: true; token: string } | FactorFailure> {
  if (!(await approvedByGuardian(context, session))) {
    const checked = await checkFactor(context, session, 'add-passkey', factor);
    if (!checked.ok) return checked;
  }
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

/** Forgets the session's confirmation to add a passkey, if there is one. */
export async function forgetAddingConfirmation(
  { auth }: Pick<PasskeysContext, 'auth'>,
  session: Pick<Session, 'id'>,
) {
  const internal = await auth.$context;
  await internal.internalAdapter.deleteVerificationByIdentifier(addingId(session));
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
 * account's e-mail address in the person's password manager, or a managed account's name.
 */
export async function passkeyOptions(
  context: Pick<PasskeysContext, 'auth' | 'db'>,
  session: Session,
  token: string | undefined,
  headers: Headers,
): Promise<PasskeyOptionsResult> {
  // Checked, not used up: a passkey the browser didn't make can be tried again.
  if (!(await addingConfirmed(context, session, token))) return { ok: false, error: 'factor' };
  const name = await accountLabel(context, session);
  const { headers: set, response } = await context.auth.api.generatePasskeyRegistrationOptions({
    headers,
    query: { name },
    returnHeaders: true,
  });
  // The library shows the session's address beside the name, which a managed account's never is.
  const options = { ...response, user: { ...response.user, displayName: name } };
  return { ok: true, options, cookies: cookiesFrom(set) };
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
 * e-mails the member that a passkey was added, in one change (ADR-0010 §2, ADR-0014 §2).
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
  return whileSignedIn(context, session, async (tx, hold) => {
    await holdAccount(tx, session.accountId);
    await hold();
    // The library writes the passkey through this transaction too.
    const auth = createAuth({ db: tx, ...librarySettings(context.auth) });
    let added: { id: string };
    try {
      added = await auth.api.verifyPasskeyRegistration({
        headers,
        body: { response: parsed.output.response },
      });
    } catch (error) {
      if (!isAPIError(error)) throw error;
      return { ok: false, error: 'failed' } as const;
    }
    await tx
      .update(passkeys)
      .set({
        ...deviceOf(client.userAgent),
        createdAt: setSinceRecovery(session.accountId, passkeys.createdAt),
      })
      .where(and(eq(passkeys.id, added.id), eq(passkeys.userId, session.accountId)));
    await queueAccountEmail(tx, context.queue, session.accountId, 'passkey-added');
    return { ok: true } as const;
  });
}

/** What the form to remove a passkey sends (CODE-12). */
export const passkeyToRemove = v.object({ passkey: v.pipe(v.string(), v.uuid()) });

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
  return whileSignedIn(context, session, async (tx, hold) => {
    await holdAccount(tx, session.accountId);
    await hold();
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
