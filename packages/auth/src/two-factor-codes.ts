import { timingSafeEqual } from 'node:crypto';
import { createOTP } from '@better-auth/utils/otp';
import { forgetCount, type JobQueue } from '@householdr/db';
import type * as v from 'valibot';
import { useRecoveryCode, type NewCodes } from './recovery-codes';
import type { SignInContext } from './sign-in';
import { appSecret, useAppCode, type eitherCode } from './two-factor-sign-in';

/** How long each code from the app lasts, as the library sets them up: 30 seconds (RFC 6238). */
const period = 30_000;

/**
 * Whether `code` is one the app set up with `secret` shows at `now`, or in the period before or
 * after, as the library accepts at sign-in. The codes are the library's own (RFC 4226, 6238); only
 * the time is ours, from the clock (CODE-26). Every period is compared in full, in constant time.
 */
export async function isAppCode(secret: string, code: string, now: Temporal.Instant) {
  const step = Math.floor(now.epochMilliseconds / period);
  const otp = createOTP(secret);
  const typed = Buffer.from(code);
  let right = false;
  for (const drift of [-1, 0, 1]) {
    const shown = Buffer.from(await otp.hotp(step + drift));
    right = (shown.length === typed.length && timingSafeEqual(shown, typed)) || right;
  }
  return right;
}

/** Whether `code` is the account's app's now, checked against its encrypted secret. */
async function appCodeIsRight(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  accountId: string,
  code: string,
) {
  const secret = await appSecret(context, accountId);
  return secret !== null && isAppCode(secret, code, context.clock.now());
}

/**
 * Checks a code of the account's own where no password came first, so the library's step after
 * one isn't there to check it, such as with a reset link (ADR-0010 §8). It is checked as at
 * sign-in, and works once in the same way: a code from the app is marked used, and a recovery code
 * is used up. One that couldn't be checked, such as without the key, stays unused. Whether to check
 * one at all, after wrong codes, is the caller's to count.
 */
export async function checkOwnCode(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock' | 'counterKey'> & { queue: JobQueue },
  accountId: string,
  typed: v.InferOutput<typeof eitherCode>,
): Promise<({ right: true } & NewCodes) | { right: false }> {
  if ('recoveryCode' in typed) {
    const { ok, ...rest } = await useRecoveryCode(context, accountId, typed.recoveryCode, {
      queue: context.queue,
    });
    return ok ? { right: true, ...('recoveryCodes' in rest ? rest : {}) } : { right: false };
  }
  const used = await useAppCode(context, accountId, typed.code);
  if (!used) return { right: false };
  let right;
  try {
    right = await appCodeIsRight(context, accountId, typed.code);
  } catch (error) {
    // The error that came first is the one to report.
    await Promise.allSettled([forgetCount(context.db, used)]);
    throw error;
  }
  if (!right) await forgetCount(context.db, used);
  return { right };
}
