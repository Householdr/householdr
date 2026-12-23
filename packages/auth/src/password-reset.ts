import type { BreachCheck } from '@householdr/adapters';
import type { Logger } from '@householdr/application';
import {
  accounts,
  countAllowed,
  forgetCount,
  withdrawAttempt,
  type CountedAttempt,
  type JobQueue,
} from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import {
  emailAllowances,
  forgetEmailChanges,
  librarySettings,
  queueAccountEmail,
} from './account-emails';
import { createAuth } from './auth';
import { AccountGone, holdAccount } from './holds';
import { passwordResetInTheMaking, resetLinkId } from './links';
import { passwordBreached, passwordLengthProblem } from './new-password';
import type { SignInContext } from './sign-in';
import { checkOwnCode } from './two-factor-codes';
import { countCodeAttempt, eitherCode, twoFactorOn } from './two-factor-sign-in';

/** What resetting a password needs from the app. */
export interface PasswordResetContext extends SignInContext {
  queue: JobQueue;
  logger: Logger;
  /** Checks a new password against known breaches; absent where the check is off (ADR-0010 §2). */
  checkBreach?: (password: string) => Promise<BreachCheck>;
}

/** What the form asking for a reset link sends (CODE-12). */
export const passwordResetRequest = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
});

/**
 * Asks for a link to choose a new password (ADR-0010 §8). Only an address with an account, within
 * the limit on e-mails to it, gets one; the answer is the same either way, so it never shows
 * whether an address has an account (§2; ADR-0017 §5, clarification).
 */
export async function requestPasswordReset(
  context: PasswordResetContext,
  input: unknown,
): Promise<{ ok: true } | { ok: false; error: 'invalid' }> {
  const parsed = v.safeParse(passwordResetRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { email } = parsed.output;
  await context.db.transaction(async (tx) => {
    const [account] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, email));
    if (!account) return;
    const allowances = emailAllowances(context.counterKey, email);
    if (!(await countAllowed(tx, allowances, context.clock.now()))) return;
    await queueAccountEmail(tx, context.queue, account.id, 'password-reset');
  });
  return { ok: true };
}

/**
 * The account of the reset link with `token`, if the link still works: it was never used and is
 * under 30 minutes old (ADR-0010 §8). The link stays as it is.
 */
export async function linkAccount(
  context: Pick<SignInContext, 'auth' | 'clock'>,
  token: string | undefined,
): Promise<string | null> {
  if (!token || token.length > 256) return null;
  const internal = await context.auth.$context;
  const link = await internal.internalAdapter.findVerificationValue(resetLinkId(token));
  if (!link || link.expiresAt.getTime() <= context.clock.now().epochMilliseconds) return null;
  return link.value;
}

/**
 * What the reset link with `token` is for and asks for, if it still works, so a page can say before
 * a new password is typed: its account's address, where the link was e-mailed, and whether a code is
 * needed too, as the account has two-factor on (ADR-0010 §8). Both show only to someone who holds a
 * link that works. Null for a link that doesn't.
 */
export async function resetLink(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  token: string | undefined,
): Promise<{ email: string; code: boolean } | null> {
  const accountId = await linkAccount(context, token);
  if (!accountId) return null;
  const [account] = await context.db
    .select({ email: accounts.email, code: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  return account ?? null;
}

/** Why what a reset link does wasn't done, for want of a right code (ADR-0010 §8). */
export type LinkCodeFailure =
  /** The account has two-factor on, and no code came (ADR-0010 §8). */
  | { ok: false; error: 'needs-code' }
  /** The code is wrong, used already, or not a code at all. */
  | { ok: false; error: 'incorrect-code' }
  /** Turned away unchecked, after repeated wrong codes (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

type LinkCode = v.InferOutput<typeof eitherCode>;

/**
 * The code that came with a reset link of `accountId`, not checked yet; none if the account has no
 * two-factor on. It is asked for only once the link is known to work, so it shows nothing to anyone
 * else.
 */
export async function linkCode(
  context: Pick<SignInContext, 'db'>,
  accountId: string,
  input: unknown,
): Promise<{ ok: true; code?: LinkCode } | LinkCodeFailure> {
  if (!(await twoFactorOn(context, accountId))) return { ok: true };
  const typed = typeof input === 'string' ? input.trim() : '';
  if (typed === '') return { ok: false, error: 'needs-code' };
  const parsed = v.safeParse(eitherCode, typed);
  // Nothing was checked, so there is nothing to count.
  if (!parsed.success) return { ok: false, error: 'incorrect-code' };
  return { ok: true, code: parsed.output };
}

/**
 * Checks `code` as at sign-in, and uses it up if it is right: with what it was counted as, a failure,
 * for the caller to take back.
 */
export async function checkLinkCode(
  context: SignInContext,
  accountId: string,
  code: LinkCode,
): Promise<{ ok: true; counted: { key: string; attempt: CountedAttempt } } | LinkCodeFailure> {
  const { key, attempt } = await countCodeAttempt(context, accountId);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  let right;
  try {
    right = await checkOwnCode(context, accountId, code);
  } catch (error) {
    // It wasn't checked, so that was no failure. The error that came first is the one to report.
    await Promise.allSettled([withdrawAttempt(context.db, attempt.counted, key)]);
    throw error;
  }
  if (!right) return { ok: false, error: 'incorrect-code' };
  return { ok: true, counted: { key, attempt: attempt.counted } };
}

/** Why what a reset link does wasn't done, for want of a right code (ADR-0010 §8). */
export type LinkCodeFailure =
  /** The account has two-factor on, and no code came (ADR-0010 §8). */
  | { ok: false; error: 'needs-code' }
  /** The code is wrong, used already, or not a code at all. */
  | { ok: false; error: 'incorrect-code' }
  /** Turned away unchecked, after repeated wrong codes (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

type LinkCode = v.InferOutput<typeof eitherCode>;

/**
 * The code that came with a reset link of `accountId`, not checked yet; none if the account has no
 * two-factor on. It is asked for only once the link is known to work, so it shows nothing to anyone
 * else.
 */
export async function linkCode(
  context: Pick<SignInContext, 'db'>,
  accountId: string,
  input: unknown,
): Promise<{ ok: true; code?: LinkCode } | LinkCodeFailure> {
  if (!(await twoFactorOn(context, accountId))) return { ok: true };
  const typed = typeof input === 'string' ? input.trim() : '';
  if (typed === '') return { ok: false, error: 'needs-code' };
  const parsed = v.safeParse(eitherCode, typed);
  // Nothing was checked, so there is nothing to count.
  if (!parsed.success) return { ok: false, error: 'incorrect-code' };
  return { ok: true, code: parsed.output };
}

/**
 * Checks `code` as at sign-in, and uses it up if it is right: with what it was counted as, a failure,
 * for the caller to take back.
 */
export async function checkLinkCode(
  context: SignInContext,
  accountId: string,
  code: LinkCode,
): Promise<{ ok: true; counted: { key: string; attempt: CountedAttempt } } | LinkCodeFailure> {
  const { key, attempt } = await countCodeAttempt(context, accountId);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  let right;
  try {
    right = await checkOwnCode(context, accountId, code);
  } catch (error) {
    // It wasn't checked, so that was no failure. The error that came first is the one to report.
    await Promise.allSettled([withdrawAttempt(context.db, attempt.counted, key)]);
    throw error;
  }
  if (!right) return { ok: false, error: 'incorrect-code' };
  return { ok: true, counted: { key, attempt: attempt.counted } };
}

export type NewPasswordResult =
  | { ok: true }
  /** At least 12 characters and at most 128 (ADR-0010 §2). */
  | { ok: false; error: 'too-short' | 'too-long' }
  /** In a known breach (ADR-0010 §2). */
  | { ok: false; error: 'breached' }
  /** The link was used already, has expired, or never was one. */
  | { ok: false; error: 'expired' }
  | LinkCodeFailure;

/**
 * Sets a new password with the token of a reset link (ADR-0010 §8). If the account has two-factor
 * on, it also needs a code from the app or a recovery code, so a stolen mailbox alone is not
 * enough. The code is checked before the link is used or anything changes: a wrong one leaves the
 * link working until it expires, and counts towards the same waits as wrong codes at sign-in
 * (§2, clarification); a right one works once, as at sign-in. The new password ends every session
 * of the account and a change of its address under way, forgets the failed sign-ins of its e-mail
 * address and the wrong codes of the account, and e-mails the member that the password was changed.
 * All but the forgetting is one change: if it fails, the old password, the link and the sessions stay.
 */
export async function setNewPassword(
  context: PasswordResetContext,
  input: { token?: unknown; password?: unknown; code?: unknown },
): Promise<NewPasswordResult> {
  const token = typeof input.token === 'string' ? input.token : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (token.length === 0 || token.length > 256) return { ok: false, error: 'expired' };
  const length = passwordLengthProblem(password);
  if (length) return { ok: false, error: length };
  const accountId = await linkAccount(context, token);
  if (!accountId) return { ok: false, error: 'expired' };
  const typed = await linkCode(context, accountId, input.code);
  if (!typed.ok) return typed;
  if (await passwordBreached(context, password)) return { ok: false, error: 'breached' };
  let counted: { key: string; attempt: CountedAttempt } | undefined;
  if (typed.code) {
    const checked = await checkLinkCode(context, accountId, typed.code);
    if (!checked.ok) return checked;
    ({ counted } = checked);
  }
  const reset: { account?: { id: string; email: string } } = {};
  try {
    await context.db.transaction(async (tx) => {
      await forgetEmailChanges(tx, accountId);
      // From here on no session starts, and a change that puts one in place of another is done.
      await holdAccount(tx, accountId);
      // The library works through this transaction too, and ends every session as it writes the
      // password. A link that is gone undoes all of it.
      const auth = createAuth({ db: tx, ...librarySettings(context.auth), clearExpired: false });
      await passwordResetInTheMaking.run(reset, () =>
        auth.api.resetPassword({ body: { token, newPassword: password } }),
      );
      await queueAccountEmail(tx, context.queue, accountId, 'password-changed');
    });
  } catch (error) {
    // Whatever went wrong, the code was right: that was no failure.
    if (counted) await withdrawAttempt(context.db, counted.attempt, counted.key);
    // The link went in the meantime.
    const gone =
      error instanceof AccountGone || (isAPIError(error) && error.body?.code === 'INVALID_TOKEN');
    if (gone) return { ok: false, error: 'expired' };
    throw error;
  }
  const { account } = reset;
  if (!account) throw new Error('The library reset no password.');
  await forgetCount(context.db, context.counterKey('sign-in:email', account.email));
  await forgetCount(context.db, context.counterKey('sign-in:account', account.id));
  return { ok: true };
}
