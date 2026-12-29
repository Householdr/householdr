import { accounts, twoFactors, type Transaction } from '@householdr/db';
import { generateRandomString, symmetricDecrypt } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { Auth } from './auth';
import { hashOf } from './links';
import type { SignInContext } from './sign-in';
import { encrypt, setupFor, type TwoFactorSetup } from './two-factor';
import { isAppCode } from './two-factor-codes';
import { appCode, useAppCode } from './two-factor-sign-in';

// Two-factor for an account that doesn't exist yet: whoever starts a household with a password sets
// up their app in the same form (ADR-0007 §2, ADR-0010 §3). Nothing is kept until the account is, so
// the page holds the app's secret in between, sealed.

/** The app's setup, and the same secret `sealed`, which the form sends back with the code. */
export interface SignUpSetup extends TwoFactorSetup {
  sealed: string;
}

/** What a sealed secret starts with, so it opens with the link it was made for and no other. */
const sealFor = (token: string) => `sign-up:${hashOf(token)}:`;

/**
 * The setup for the app of whoever opened the sign-up link of `token`, sent to `email`: with a new
 * secret, or the one they set it up with already.
 */
export async function signUpSetup(
  auth: Auth,
  token: string,
  email: string,
  // As long and as random as the library's own.
  secret = generateRandomString(32),
): Promise<SignUpSetup> {
  return { ...setupFor(secret, email), sealed: await encrypt(auth, sealFor(token) + secret) };
}

/**
 * The secret in `sealed`, or null if this server didn't make it for this link. It is encrypted and
 * signed with the TOTP key, as a stored one is (ADR-0017 §7), and works no longer than the link.
 */
export async function openSignUpSetup(auth: Auth, token: string, sealed: unknown) {
  const sent = v.safeParse(v.pipe(v.string(), v.maxLength(1024)), sealed);
  if (!sent.success) return null;
  const { secretConfig } = await auth.$context;
  const opened = await symmetricDecrypt({ key: secretConfig, data: sent.output }).catch(() => '');
  const seal = sealFor(token);
  return opened.startsWith(seal) ? opened.slice(seal.length) : null;
}

/** The code typed, if the app set up with `secret` shows it now. */
export async function signUpCode(
  { clock }: Pick<SignInContext, 'clock'>,
  secret: string,
  typed: unknown,
) {
  const code = v.safeParse(appCode, typed);
  if (!code.success) return null;
  return (await isAppCode(secret, code.output, clock.now())) ? code.output : null;
}

/**
 * Turns two-factor on for the account being created, with the secret its app was set up with. The
 * `code` that showed so is used up: it doesn't sign in as well (ADR-0010 §2).
 */
export async function giveTwoFactor(
  context: Pick<SignInContext, 'auth' | 'clock' | 'counterKey'>,
  tx: Transaction,
  accountId: string,
  { secret, code }: { secret: string; code: string },
) {
  await tx.insert(twoFactors).values({
    userId: accountId,
    secret: await encrypt(context.auth, secret),
    // The library's own list stays empty: every account has its codes elsewhere (ADR-0030 §1).
    backupCodes: await encrypt(context.auth, '[]'),
    verified: true,
  });
  await tx.update(accounts).set({ twoFactorEnabled: true }).where(eq(accounts.id, accountId));
  await useAppCode({ ...context, db: tx }, accountId, code);
}
