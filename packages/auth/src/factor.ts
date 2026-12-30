import {
  accountCode,
  canForOwnAccount,
  recoveryWait,
  type RecoveryWaits,
} from '@householdr/application';
import { sessions, verifications } from '@householdr/db';
import { eq, like } from 'drizzle-orm';
import * as v from 'valibot';
import { accountAddress } from './account';
import { cookieHeader, type Cookie } from './cookies';
import { passkeyChallenge, passkeyVerified, signedChallenge } from './passkey-sign-in';
import { currentSession, type Session } from './sessions';
import { passwordSession, type Client, type SignInContext } from './sign-in';
import { useCodeBesidePassword } from './two-factor-codes';
import { codeSession, eitherCode } from './two-factor-sign-in';
import { twoFactorOn } from './two-factor-step';

/**
 * The changes to how an account signs in, and connecting an assistant (ADR-0053 §3), that ask for one of its factors, however recent the sign-in
 * is (ADR-0028 §3): in the request that makes them, or, to add a passkey, in one just before it
 * (`confirmAddingPasskey`).
 */
const factorChanges = [
  'email',
  'password',
  'add-passkey',
  'remove-passkey',
  'two-factor-on',
  'two-factor-off',
  'recovery-codes',
  'take-over',
  'assistant',
] as const;

export type FactorChange = (typeof factorChanges)[number];

/** Those that wait after a recovery with a code, whatever factor comes with them (ADR-0030 §2). */
const waitingChanges: readonly FactorChange[] = [
  'email',
  'remove-passkey',
  'two-factor-on',
  'two-factor-off',
  'recovery-codes',
  'assistant',
];

/** Those of passkeys, the only sign-in method a managed account has (ADR-0010 §7). */
const passkeyChanges: readonly FactorChange[] = ['add-passkey', 'remove-passkey'];

/** What an account has to be allowed to make `change` to itself (ADR-0017 §2). */
function actionOf(change: FactorChange) {
  if (change === 'take-over') return 'account.takeOver';
  // As a key, which any adult can make, whatever their account; a child is refused before this.
  if (change === 'assistant') return 'account.sessions';
  return passkeyChanges.includes(change) ? 'account.passkeys' : 'account.signIn';
}

/** What a change's request carries to show it comes from the account's holder (ADR-0028 §3). */
export interface Factor {
  /** The account's password, with `code` while it has two-factor on or a passkey (ADR-0037 §1). */
  password?: unknown;
  /** A code from the account's authenticator app, or one of its recovery codes. */
  code?: unknown;
  /**
   * Or a passkey's answer to a challenge from `factorChallenge` for this change, in WebAuthn's JSON
   * form, or that as a string, as a form sends it.
   */
  passkey?: unknown;
  /** The request's headers: their cookie keeps the passkey's challenge. */
  headers: Headers;
  /** Who sent it, for a wrong password to count as a sign-in's does (ADR-0010 §2, clarification). */
  client: Client;
}

export type FactorFailure =
  /** A managed account has no address, password, two factors or recovery codes (ADR-0010 §7). */
  | { ok: false; error: 'not-allowed' }
  | RecoveryWaits
  /** None came with the change: the page asks for one. */
  | { ok: false; error: 'factor' }
  /** The password is wrong. */
  | { ok: false; error: 'incorrect' }
  /** The code is wrong or missing. */
  | { ok: false; error: 'incorrect-code' }
  /** The account's last recovery code: only making new ones takes it (ADR-0030 §1). */
  | { ok: false; error: 'last-code' }
  /** Not a passkey of the account, or not its answer to a challenge for this change and session. */
  | { ok: false; error: 'passkey' }
  /** Turned away unchecked, after repeated failures (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/** How long a passkey challenge for a change works: as long as the library's own challenge. */
const challengeLifetime = Temporal.Duration.from({ minutes: 5 });

/** How the library's table knows the change a passkey challenge was given for: by it, hashed. */
const factorChallengeId = (challenge: string) => `factor-challenge:${challenge}`;

/** What it binds the challenge to: the session, then the change, apart by a space. */
const factorChallengeValue = (session: Session, change: FactorChange) => `${session.id} ${change}`;

/** Which rows of the library's table bind a challenge to a change of the session `sessionId`. */
export const factorChallengesOf = (sessionId: string) =>
  like(verifications.value, `${sessionId} %`);

/** What the page asks a challenge for (CODE-12). */
const challengeRequest = v.object({ change: v.picklist(factorChanges) });

type FactorChallengeResult =
  /** What the browser needs for one of the account's passkeys to answer, and the cookie that keeps it. */
  { ok: true; options: unknown; cookies: Cookie[] } | { ok: false; error: 'invalid' };

/**
 * Starts confirming one change of the session's with a passkey (ADR-0028 §3): a challenge only the
 * account's own passkeys can answer, since the request `headers` carry its session, which works once
 * and for five minutes, and only for that change of that session.
 */
export async function factorChallenge(
  context: Pick<SignInContext, 'auth' | 'db'>,
  session: Session,
  headers: Headers,
  input: unknown,
): Promise<FactorChallengeResult> {
  const parsed = v.safeParse(challengeRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { options, cookies } = await passkeyChallenge(context, headers);
  const { challenge } = options as { challenge: string };
  const internal = await context.auth.$context;
  // As the library's own challenge, by the system's clock, which its clean-up goes by.
  const expiresAt = Temporal.Now.instant().add(challengeLifetime);
  await internal.internalAdapter.createVerificationValue({
    identifier: factorChallengeId(challenge),
    value: factorChallengeValue(session, parsed.output.change),
    expiresAt: new Date(expiresAt.epochMilliseconds),
  });
  return { ok: true, options, cookies };
}

/**
 * Checks that the request making `change` comes from the holder of the session's account, with one
 * of the factors it had before: a passkey, or its password (ADR-0028 §3), with a code from its app
 * or a recovery code while two-factor is on, and a recovery code while it has only a passkey besides
 * (ADR-0037 §1). It signs nothing in: the session the check makes ends at once, and `session` stays
 * as it was. A wrong password or code counts as at sign-in, and a
 * passkey's challenge, or a recovery code, is used up (ADR-0010 §2). A change that waits after a
 * recovery, or one the account may not make, is refused before anything is checked (ADR-0030 §2,
 * ADR-0010 §7).
 */
export async function checkFactor(
  context: SignInContext,
  session: Session,
  change: FactorChange,
  factor: Factor,
): Promise<{ ok: true } | FactorFailure> {
  const action = actionOf(change);
  if (!(await canForOwnAccount(context.db, session.accountId, action))) {
    return { ok: false, error: 'not-allowed' };
  }
  if (waitingChanges.includes(change)) {
    if (await recoveryWait(context, session.accountId)) {
      return { ok: false, error: 'recovery-wait' };
    }
  }
  if (given(factor.passkey)) {
    const confirmed = await passkeyFactor(context, session, change, factor);
    return confirmed ? { ok: true } : { ok: false, error: 'passkey' };
  }
  if (!given(factor.password)) return { ok: false, error: 'factor' };
  const beside = await accountCode(context.db, session.accountId);
  const code = v.safeParse(eitherCode, factor.code);
  // Without two-factor, only a recovery code can be one, and nothing is checked without it.
  const recoveryCode = code.success && 'recoveryCode' in code.output && code.output.recoveryCode;
  if (beside === 'recovery' && !recoveryCode) return { ok: false, error: 'incorrect-code' };
  // Ten new ones are shown at sign-in and by making them, but not by every other change.
  const keepLast = change !== 'recovery-codes';
  const signedIn = await signInAgain(
    context,
    session,
    factor.password,
    code.success ? code.output : null,
    factor.client,
    { keepLast },
  );
  if (!signedIn.ok) return signedIn;
  await endSession(context, signedIn.cookies);
  if (beside !== 'recovery' || !recoveryCode) return { ok: true };
  return useCodeBesidePassword(context, session.accountId, recoveryCode, { keepLast });
}

/** Whether a field was sent, and filled in. */
const given = (value: unknown) => (typeof value === 'string' ? value !== '' : value != null);

/** A passkey's answer as a form sends it, a string of JSON, or as it is. */
function answerOf(passkey: unknown): unknown {
  if (typeof passkey !== 'string') return passkey;
  try {
    return JSON.parse(passkey);
  } catch {
    return null;
  }
}

/** The challenge an answer says it signed, from its client data; the library checks it's so. */
export function challengeOf(clientDataJSON: string) {
  try {
    const data: unknown = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString());
    return v.is(v.object({ challenge: v.string() }), data) ? data.challenge : null;
  } catch {
    return null;
  }
}

/**
 * Whether one of the account's passkeys answered a challenge given for `change` of `session`. The
 * challenge's binding is used up first, whatever comes of it, as the library's own challenge is.
 */
async function passkeyFactor(
  context: SignInContext,
  session: Session,
  change: FactorChange,
  factor: Factor,
) {
  const parsed = v.safeParse(signedChallenge, { response: answerOf(factor.passkey) });
  if (!parsed.success) return false;
  const challenge = challengeOf(parsed.output.response.response.clientDataJSON);
  if (!challenge) return false;
  const internal = await context.auth.$context;
  const binding = await internal.internalAdapter.findVerificationValue(
    factorChallengeId(challenge),
  );
  if (!binding) return false;
  const used = await context.db
    .delete(verifications)
    .where(eq(verifications.id, binding.id))
    .returning({ id: verifications.id });
  if (used.length === 0) return false;
  if (binding.expiresAt.getTime() <= context.clock.now().epochMilliseconds) return false;
  if (binding.value !== factorChallengeValue(session, change)) return false;
  const verified = await passkeyVerified(context, factor.headers, parsed.output);
  if (!verified) return false;
  // Nothing signs in here: the session the library started for the answer ends at once.
  await context.db.delete(sessions).where(eq(sessions.id, verified.session.id));
  return verified.session.userId === session.accountId;
}

/** A code from the app or a recovery code, as the step after a right password takes it. */
type Code = v.InferOutput<typeof eitherCode>;

type SignInAgainResult =
  /** The new session's cookies. */
  | { ok: true; cookies: Cookie[] }
  | { ok: false; error: 'incorrect' | 'incorrect-code' }
  | { ok: false; error: 'last-code' }
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/**
 * Signs in to the account of `session` again, with its password and, while two-factor is on, with
 * `code`, from `client`: failures count as a sign-in's do (ADR-0010 §2, clarification). The new
 * session is the caller's to keep or to end.
 */
export async function signInAgain(
  context: SignInContext,
  session: Session,
  password: unknown,
  code: Code | null,
  client: Client,
  options?: { keepLast?: boolean },
): Promise<SignInAgainResult> {
  // Nothing is checked without a code that could be one.
  if (!code && (await twoFactorOn(context, session.accountId))) {
    return { ok: false, error: 'incorrect-code' };
  }
  const email = await accountAddress(context, session);
  // A managed account, which has no password either (ADR-0010 §7).
  if (email === null) return { ok: false, error: 'incorrect' };
  const result = await passwordSession(context, { email, password }, client);
  if (result.ok) return { ok: true, cookies: result.cookies };
  if (result.error === 'wait') return { ok: false, error: 'wait', until: result.until };
  if (result.error !== 'needs-code') return { ok: false, error: 'incorrect' };
  // Two-factor was turned on since: there is no code to check.
  if (!code) return { ok: false, error: 'incorrect-code' };
  // The step the right password started goes no further than here.
  const step = new Headers({
    cookie: cookieHeader(result.cookies),
    ...(client.userAgent ? { 'user-agent': client.userAgent } : {}),
  });
  const coded = await codeSession(context, step, code, options);
  if (coded.ok) return { ok: true, cookies: coded.cookies };
  if (coded.error === 'wait') return { ok: false, error: 'wait', until: coded.until };
  if (coded.error === 'last-code') return { ok: false, error: 'last-code' };
  return { ok: false, error: 'incorrect-code' };
}

/** Ends the session whose cookie is among `cookies`. */
async function endSession(context: SignInContext, cookies: Cookie[]) {
  const { session } = await currentSession(
    context.auth,
    new Headers({ cookie: cookieHeader(cookies) }),
  );
  if (!session) throw new Error('The sign-in started no session.');
  await context.db.delete(sessions).where(eq(sessions.id, session.id));
}
