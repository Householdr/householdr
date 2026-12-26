import type { Clock } from '@householdr/application';
import {
  countAttempt,
  forgetCount,
  withdrawAttempt,
  type Database,
  type JobQueue,
} from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import * as v from 'valibot';
import type { Auth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { addressPrefix, type CounterKey } from './counter-keys';
import { finishSignIn } from './known-browsers';
import { sessionCookie } from './sessions';
import { passwordHashAt, settledPasswordHashAt } from './stored-password';
import { twoFactorOn } from './two-factor-sign-in';
import { bindStep } from './two-factor-step';
import { forgetFailuresAfter, signInWaits, waitAfter } from './waits';

/** What the password sign-in form sends (CODE-12). */
export const passwordSignIn = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
  password: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
});

/** What signing in needs from the app. */
export interface SignInContext {
  auth: Auth;
  db: Database;
  clock: Clock;
  counterKey: CounterKey;
}

export type SignInResult =
  /** Signed in: the session's cookie, for the response to set. */
  | { ok: true; cookies: Cookie[] }
  /** Shown as "e-mail or password is incorrect", whichever it was (ADR-0010 §2). */
  | { ok: false; error: 'incorrect' }
  /** The password was right, but the e-mail address isn't confirmed yet (ADR-0010 §1). */
  | { ok: false; error: 'unverified' }
  /**
   * The password was right, and the account has two-factor on: no session yet, only the cookie of
   * a step that waits 10 minutes for a code (`signInWithCode`, ADR-0010 §2).
   */
  | { ok: false; error: 'needs-code'; cookies: Cookie[] }
  /** The password was right, and no code is needed, but the account is suspended (ADR-0018 §8). */
  | { ok: false; error: 'suspended' }
  /** Turned away unchecked, after repeated failures (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/** A session a sign-in started, for the account it is of. */
export type StartedSession = { ok: true; accountId: string; cookies: Cookie[] };

/** Where an attempt comes from. */
export interface Client {
  /** Its IP address. */
  address: string;
  /** Its browser's user agent, if it sent one. */
  userAgent: string | null;
  /**
   * The random value of its browser's own cookie, which the app gives every browser that signs in:
   * without one, nobody is told that it is new (ADR-0010 §2, clarification).
   */
  browser?: string;
}

/**
 * Counts an attempt to get in with `email` from `client` as a failure, under both, until it turns
 * out not to be one (ADR-0010 §2, clarification).
 */
export async function countSignIn(context: SignInContext, email: string, client: Client) {
  const emailKey = context.counterKey('sign-in:email', email);
  const addressKey = context.counterKey('sign-in:address', addressPrefix(client.address));
  const attempt = await countAttempt(
    context.db,
    [
      { key: emailKey, waitAfter: (failures) => waitAfter(signInWaits.email, failures) },
      { key: addressKey, waitAfter: (failures) => waitAfter(signInWaits.address, failures) },
    ],
    context.clock.now(),
    forgetFailuresAfter,
  );
  return { attempt, emailKey, addressKey };
}

/**
 * Signs in with an e-mail address and a password, from `client` (ADR-0010 §2). Every attempt
 * counts as a failure, under the e-mail address typed and under the client's IP address, until it
 * turns out not to be one; after repeated failures the next attempt waits, and one made during the
 * wait is turned away without its password being checked (§2, clarification). The session keeps
 * the names of the client's browser and system (§6). An account with two-factor on gets no session
 * yet: a code comes first. A finished one is recorded (ADR-0012 §2), with an e-mail if the browser
 * is new to the account (§2). A sign-in under way as the password changes needs the new one (§8).
 */
export async function signInWithPassword(
  context: SignInContext & { queue: JobQueue },
  input: unknown,
  client: Client,
): Promise<SignInResult> {
  const result = await passwordSession(context, input, client);
  if (!result.ok) return result;
  const finished = await finishSignIn(context, result.accountId, client);
  if (!finished) return { ok: false, error: 'suspended' };
  return { ok: true, cookies: result.cookies };
}

/**
 * The session a right password starts, for `signInWithPassword`, or to check it is still the same
 * person (`signInAgain`), which isn't recorded as a sign-in.
 */
export async function passwordSession(
  context: SignInContext,
  input: unknown,
  client: Client,
): Promise<StartedSession | Extract<SignInResult, { ok: false }>> {
  const parsed = v.safeParse(passwordSignIn, input);
  // Nothing was checked, so there is nothing to count.
  if (!parsed.success) return { ok: false, error: 'incorrect' };
  const { email, password } = parsed.output;
  const { attempt, emailKey, addressKey } = await countSignIn(context, email, client);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  const before = await passwordHashAt(context, email);
  try {
    const { headers, response } = await context.auth.api.signInEmail({
      body: { email, password },
      headers: new Headers(client.userAgent ? { 'user-agent': client.userAgent } : {}),
      returnHeaders: true,
    });
    const hash = await stillStored(context, email, password, before);
    if (!hash) {
      if (!('twoFactorRedirect' in response)) {
        const internal = await context.auth.$context;
        await internal.internalAdapter.deleteSession(response.token);
      }
      return { ok: false, error: 'incorrect' };
    }
    // The two-factor plugin answers in the sign-in's place. The password was right, so this was no
    // failure; the e-mail address's count goes once the code is right too.
    if ('twoFactorRedirect' in response) {
      await withdrawAttempt(context.db, attempt.counted, emailKey);
      await withdrawAttempt(context.db, attempt.counted, addressKey);
      // The library clears the session's cookie here, but whoever is signed in on this browser stays
      // so until the code is right (§6, clarification).
      const cookies = cookiesFrom(headers).filter(({ name }) => name !== sessionCookie);
      await bindStep(context, cookies, hash);
      return { ok: false, error: 'needs-code', cookies };
    }
    // Two-factor was turned on since, which signs out every session begun before it (ADR-0037 §1,
    // clarification): the library starts over, and now asks for a code.
    if (await twoFactorOn(context, response.user.id)) {
      const internal = await context.auth.$context;
      await internal.internalAdapter.deleteSession(response.token);
      await withdrawAttempt(context.db, attempt.counted, emailKey);
      await withdrawAttempt(context.db, attempt.counted, addressKey);
      return await passwordSession(context, input, client);
    }
    // Signing in clears the e-mail address's count, never the IP address's.
    await forgetCount(context.db, emailKey);
    await withdrawAttempt(context.db, attempt.counted, addressKey);
    return { ok: true, accountId: response.user.id, cookies: cookiesFrom(headers) };
  } catch (error) {
    if (!isAPIError(error)) throw error;
    if (error.body?.code === 'EMAIL_NOT_VERIFIED') {
      await withdrawAttempt(context.db, attempt.counted, emailKey);
      await withdrawAttempt(context.db, attempt.counted, addressKey);
      return { ok: false, error: 'unverified' };
    }
    if (error.body?.code === 'INVALID_EMAIL_OR_PASSWORD') return { ok: false, error: 'incorrect' };
    throw error;
  }
}

/**
 * The hash `password` is stored as for the account at `email`, now that the library accepted it;
 * null if the password changed since. `before` is what was stored before that: the same hash still, and
 * nothing changed. Another one is checked, as the new password may be the one that was typed.
 */
async function stillStored(
  context: SignInContext,
  email: string,
  password: string,
  before: string | null,
) {
  const hash = await settledPasswordHashAt(context, email);
  if (!hash || hash === before) return hash;
  const internal = await context.auth.$context;
  return (await internal.password.verify({ hash, password })) ? hash : null;
}
