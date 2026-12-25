import { createOTP } from '@better-auth/utils/otp';
import {
  accounts,
  countAllowed,
  countAttempt,
  forgetCount,
  twoFactors,
  withdrawAttempt,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { symmetricDecrypt } from 'better-auth/crypto';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { authWithin, type Auth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { AccountGone, holdAccount } from './holds';
import { finishSignIn } from './known-browsers';
import {
  codeHash,
  recoveryCode,
  useRecoveryCodeOf,
  type NewCodes,
  type UseOptions,
} from './recovery-codes';
import type { Client, SignInContext, StartedSession } from './sign-in';
import { isSuspended } from './suspension';
import { stepCookie, stepIn, stepOf } from './two-factor-step';
import { forgetFailuresAfter, signInWaits, waitAfter } from './waits';

const spaces = /\s/g;

/** A code from an authenticator app: six digits, which apps often show in two groups (CODE-12). */
export const appCode = v.pipe(
  v.string(),
  v.maxLength(20),
  v.transform((code) => code.replace(spaces, '')),
  v.regex(/^\d{6}$/),
);

/** What the forms after a right password send: a code from the app, or a recovery code. */
const codeInput = v.union([v.object({ code: appCode }), v.object({ recoveryCode })]);

/**
 * A code typed in a field that takes either kind, told apart by their shapes: six digits from the
 * app, or the sixteen characters of a recovery code.
 */
export const eitherCode = v.union([
  v.pipe(
    appCode,
    v.transform((code) => ({ code })),
  ),
  v.pipe(
    recoveryCode,
    v.transform((code) => ({ recoveryCode: code })),
  ),
]);

/**
 * How long a code from the app is refused after it was used: the library takes the codes of the
 * step before and after the current one too, so a code works for at most 90 seconds.
 */
const usedCodeRemembered = Temporal.Duration.from({ minutes: 2 });

export type CodeResult =
  /** Signed in: the new session's cookie, and the step's cookie cleared. */
  | ({ ok: true; cookies: Cookie[] } & NewCodes)
  /** The code is wrong, used already, or not a code at all. */
  | { ok: false; error: 'incorrect' }
  /** The account's last recovery code, where `keepLast`: right, but not used up. */
  | { ok: false; error: 'last-code' }
  /**
   * No step waits for a code: it is over 10 minutes old, is used up, never was, or the password it
   * was started with has changed.
   */
  | { ok: false; error: 'expired' }
  /** The code was right, but the account is suspended (ADR-0018 §8). */
  | { ok: false; error: 'suspended' }
  /** Turned away unchecked, after repeated wrong codes (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

/**
 * Counts an attempt at a code for the account as a failure, until it turns out not to be one, under
 * the same waits as passwords but with 15 minutes as the longest (ADR-0010 §2, clarification):
 * with the key it is counted under, or until when it waits, unchecked and uncounted.
 */
export async function countCodeAttempt(
  context: Pick<SignInContext, 'db' | 'clock' | 'counterKey'>,
  accountId: string,
) {
  const key = context.counterKey('sign-in:account', accountId);
  const attempt = await countAttempt(
    context.db,
    [{ key, waitAfter: (failures) => waitAfter(signInWaits.account, failures) }],
    context.clock.now(),
    forgetFailuresAfter,
  );
  return { key, attempt };
}

/** The key a used code of the account's app is remembered by, without the code itself. */
export const usedCodeKey = (
  context: Pick<SignInContext, 'counterKey'>,
  accountId: string,
  code: string,
) => context.counterKey('two-factor:code', `${accountId}\n${code}`);

/**
 * Marks a code from the account's app as used before it is checked, so two requests can't both
 * get in with it: the key to unmark it by if it turns out wrong, or null if it was used already.
 */
export async function useAppCode(
  context: Pick<SignInContext, 'clock' | 'counterKey'> & { db: Database | Transaction },
  accountId: string,
  code: string,
) {
  const used = usedCodeKey(context, accountId, code);
  const fresh = [{ key: used, max: 1, window: usedCodeRemembered }];
  const allowed = await context.db.transaction((tx) =>
    countAllowed(tx, fresh, context.clock.now()),
  );
  return allowed ? used : null;
}

/** The secret the account's app was set up with, while two-factor is on; null otherwise. */
export async function appSecret(
  context: { auth: Auth; db: Database | Transaction },
  accountId: string,
) {
  const [row] = await context.db
    .select({ secret: twoFactors.secret })
    .from(twoFactors)
    .where(and(eq(twoFactors.userId, accountId), eq(twoFactors.verified, true)));
  if (!row) return null;
  const { secretConfig } = await context.auth.$context;
  return symmetricDecrypt({ key: secretConfig, data: row.secret });
}

/** Whether the account has two-factor on, so a password alone doesn't sign in to it. */
export async function twoFactorOn(context: Pick<SignInContext, 'db'>, accountId: string) {
  const [account] = await context.db
    .select({ on: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  return account?.on ?? false;
}

/**
 * Whether the request carries a step that waits for a code, so the page that asks for one has
 * something to ask it for.
 */
export async function codeAwaited(context: Pick<SignInContext, 'auth' | 'db'>, headers: Headers) {
  return (await stepIn(context, headers)) !== null;
}

/**
 * Finishes signing in after a right password with a code from the account's authenticator app, or
 * one of its recovery codes, each of which works once (ADR-0010 §2). Wrong codes are counted per
 * account, under the same waits as passwords but with 15 minutes as the longest; an attempt during
 * a wait is turned away unchecked (§2, clarification). Of the request, only the step's cookie and
 * the user agent are passed on, so a session already on this device can't stand in for the step. A
 * sign-in under way as the password changes needs the new one, so its step is over (§8). The last
 * recovery code comes back as ten new ones (ADR-0030 §1). A finished sign-in is recorded, as from
 * `client` (ADR-0012 §2).
 */
export async function signInWithCode(
  context: SignInContext & { queue: JobQueue },
  headers: Headers,
  input: unknown,
  client: Client,
): Promise<CodeResult> {
  const result = await codeSession(context, headers, input, { queue: context.queue });
  if (!result.ok) return result;
  const { accountId, ...signedIn } = result;
  const finished = await finishSignIn(context, accountId, client);
  if (!finished) return { ok: false, error: 'suspended' };
  return signedIn;
}

/**
 * The session a right code starts, for `signInWithCode`, or to check it is still the same person
 * (`signInAgain`), which isn't recorded as a sign-in. `keepLast` refuses the last recovery code,
 * where ten new ones can't be shown.
 */
export async function codeSession(
  context: SignInContext,
  headers: Headers,
  input: unknown,
  options?: UseOptions,
): Promise<(StartedSession & NewCodes) | Extract<CodeResult, { ok: false }>> {
  const parsed = v.safeParse(codeInput, input);
  // Nothing was checked, so there is nothing to count.
  if (!parsed.success) return { ok: false, error: 'incorrect' };
  const started = await stepIn(context, headers);
  if (!started) return { ok: false, error: 'expired' };
  const { accountId } = started;
  const { key: accountKey, attempt } = await countCodeAttempt(context, accountId);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  const step = new Headers({ cookie: `${stepCookie}=${encodeURIComponent(stepOf(headers))}` });
  const userAgent = headers.get('user-agent');
  if (userAgent) step.set('user-agent', userAgent);
  /** Finishes signing in with a code the library knows, which accepts it only for its step. */
  const finish = async (auth: Auth, db: Database | Transaction, code: string) => {
    const { headers: set, response } = await auth.api.verifyTOTP({
      body: { code },
      headers: step,
      returnHeaders: true,
    });
    const kept = await started.passwordKept(db);
    if (!kept) {
      if (!response.token) throw new Error('The library started no session.');
      await (await auth.$context).internalAdapter.deleteSession(response.token);
    }
    return { ok: true, kept, email: response.user.email, cookies: cookiesFrom(set) } as const;
  };
  // A code from the app works once, and is unmarked if it turns out wrong.
  let used: string | undefined;
  if ('code' in parsed.output) {
    const marked = await useAppCode(context, accountId, parsed.output.code);
    if (!marked) return { ok: false, error: 'incorrect' };
    used = marked;
  }
  let accepted = false;
  try {
    const finished =
      'code' in parsed.output
        ? await finish(context.auth, context.db, parsed.output.code)
        : await withRecoveryCode(context, accountId, parsed.output.recoveryCode, finish, options);
    if (!finished.ok) {
      // Right, so no failure.
      if (finished.error !== 'incorrect') {
        await withdrawAttempt(context.db, attempt.counted, accountKey);
      }
      return finished;
    }
    accepted = true;
    const { kept, email, ...signedIn } = finished;
    // The password changed as the code was checked. The code was right, so this was no failure, but
    // signing in starts again.
    if (!kept) {
      await withdrawAttempt(context.db, attempt.counted, accountKey);
      return { ok: false, error: 'expired' };
    }
    // Signing in clears the counts of the account and of its e-mail address (§2, clarification).
    await forgetCount(context.db, accountKey);
    await forgetCount(context.db, context.counterKey('sign-in:email', email));
    return { ...signedIn, accountId };
  } catch (error) {
    if (!isAPIError(error)) {
      // It couldn't be checked, such as without the key: that was no failure, and the code can be
      // used again. The error that came first is the one to report.
      if (!accepted) {
        await Promise.allSettled([
          withdrawAttempt(context.db, attempt.counted, accountKey),
          ...(used ? [forgetCount(context.db, used)] : []),
        ]);
      }
      throw error;
    }
    if (used) await forgetCount(context.db, used);
    const code = error.body?.code ?? '';
    if (code === 'INVALID_CODE') return { ok: false, error: 'incorrect' };
    // The step is gone, so no code was checked, and nothing is counted.
    await withdrawAttempt(context.db, attempt.counted, accountKey);
    if (
      [
        'INVALID_TWO_FACTOR_COOKIE',
        'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE',
        'TOTP_NOT_ENABLED',
      ].includes(code)
    ) {
      return { ok: false, error: 'expired' };
    }
    throw error;
  }
}

/** A sign-in the library finished, and whether the password is still the one it started with. */
interface Finished {
  ok: true;
  kept: boolean;
  email: string;
  cookies: Cookie[];
}

/** The password changed as the code was checked, thrown so that the transaction keeps nothing. */
class PasswordChanged extends Error {
  constructor(readonly finished: Finished) {
    super('The password changed.');
  }
}

/** The account is suspended, thrown so that the transaction keeps nothing. */
class Suspended extends Error {}

/**
 * Finishes signing in with a recovery code in the place of the app's code (ADR-0030 §1): the
 * library, which knows only that one, gets the one the app shows now. The code is used up in the
 * same transaction, so it stays unless the sign-in is finished, and the ten new ones after the last
 * are always shown. So a suspended account keeps its codes (ADR-0018 §8, clarifications).
 */
async function withRecoveryCode(
  context: SignInContext,
  accountId: string,
  code: string,
  finish: (auth: Auth, tx: Transaction, code: string) => Promise<Finished>,
  options?: UseOptions,
): Promise<(Finished & NewCodes) | { ok: false; error: 'incorrect' | 'last-code' | 'suspended' }> {
  const hash = await codeHash(accountId, code);
  try {
    return await context.db.transaction(async (tx) => {
      await holdAccount(tx, accountId);
      const spent = await useRecoveryCodeOf(tx, accountId, hash, options);
      if (!spent.ok) return spent;
      const auth = await authWithin(context.auth, tx);
      const secret = await appSecret({ auth, db: tx }, accountId);
      const shown = secret === null ? '' : await createOTP(secret).totp();
      const finished = await finish(auth, tx, shown);
      if (!finished.kept) throw new PasswordChanged(finished);
      if (await isSuspended(tx, accountId)) throw new Suspended('The account is suspended.');
      return { ...finished, ...spent };
    });
  } catch (error) {
    if (error instanceof AccountGone) return { ok: false, error: 'incorrect' };
    if (error instanceof PasswordChanged) return error.finished;
    if (error instanceof Suspended) return { ok: false, error: 'suspended' };
    throw error;
  }
}
