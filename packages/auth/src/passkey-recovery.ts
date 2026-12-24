import { accounts, credentials, passkeys, sessions, withdrawAttempt } from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { forgetEmailChanges, librarySettings, queueAccountEmail } from './account-emails';
import { createAuth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { deviceOf } from './device';
import { challengeOf } from './factor';
import { CodeUsed, redeemCode, undoRecovery } from './code-recovery';
import { AccountGone, holdAccount } from './holds';
import { accountRecovering, hashOf, resetLinkId } from './links';
import { challengeHeaders } from './passkey-sign-up';
import type { PasskeysContext } from './passkeys';
import { checkLinkCode, linkAccount, linkCode, type LinkCodeFailure } from './password-reset';
import type { NewCodes } from './recovery-codes';
import type { Client, SignInContext } from './sign-in';
import { knowOnlyThisBrowser } from './known-browsers';

/**
 * Whether the reset link with `token` can also register a new passkey: it still works, and its
 * account has a passkey, which its holder may have lost, or no way to sign in at all, as after a
 * child took it over (ADR-0010 §7, §8, clarifications).
 */
export async function recoversPasskey(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  token: string | undefined,
): Promise<boolean> {
  const link = await linkAccount(context, token);
  return link !== null && (await mayRegister(context, link.accountId));
}

/** Whether what the reset link with `token` makes is its account's first way to sign in. */
export async function makesFirstWayIn(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  token: string | undefined,
): Promise<boolean> {
  const link = await linkAccount(context, token);
  if (!link) return false;
  return (
    !(await hasPasskey(context, link.accountId)) && !(await hasPassword(context, link.accountId))
  );
}

const mayRegister = async (context: Pick<SignInContext, 'db'>, accountId: string) =>
  (await hasPasskey(context, accountId)) || !(await hasPassword(context, accountId));

async function hasPassword({ db }: Pick<SignInContext, 'db'>, accountId: string) {
  const [password] = await db
    .select({ id: credentials.id })
    .from(credentials)
    .where(eq(credentials.userId, accountId))
    .limit(1);
  return password !== undefined;
}

async function hasPasskey({ db }: Pick<SignInContext, 'db'>, accountId: string) {
  const [passkey] = await db
    .select({ id: passkeys.id })
    .from(passkeys)
    .where(eq(passkeys.userId, accountId))
    .limit(1);
  return passkey !== undefined;
}

/** How long a challenge for the new passkey works: as long as the library's own. */
const challengeLifetime = Temporal.Duration.from({ minutes: 5 });

/** How the library's table knows a challenge was given for a reset link: by it, hashed. */
const recoveryChallengeId = (challenge: string) => `recovery-challenge:${challenge}`;

/** What it binds the challenge to: the account, the link, and whether a code was checked. */
const recoveryChallengeValue = (accountId: string, token: string, code: boolean) =>
  `recover-passkey ${accountId} ${hashOf(token)} ${code ? 'code' : 'no-code'}`;

type RecoveryOptionsResult =
  /** What the browser needs to make the passkey, and the cookie that keeps its challenge. */
  | ({ ok: true; options: unknown; cookies: Cookie[] } & NewCodes)
  /** The link was used already, has expired, or never was one; or its account has only a password. */
  | { ok: false; error: 'expired' }
  | LinkCodeFailure;

/**
 * Starts registering a new passkey with the token of a reset link, for someone who lost theirs or has
 * no way to sign in yet (ADR-0010 §8): a challenge for the browser, which works once and for five
 * minutes, and only with this link. If the account has two-factor on, it needs a code from the app
 * or a recovery code first, as a new password does, checked and counted in the same way. The link
 * stays as it is.
 */
export async function recoveryPasskeyOptions(
  context: PasskeysContext,
  token: string | undefined,
  input: { code?: unknown },
): Promise<RecoveryOptionsResult> {
  const link = await linkAccount(context, token);
  if (!token || !link || !(await mayRegister(context, link.accountId))) {
    return { ok: false, error: 'expired' };
  }
  const { accountId } = link;
  const typed = await linkCode(context, link, input.code);
  if (!typed.ok) return typed;
  let newCodes: NewCodes = {};
  if (typed.code) {
    const checked = await checkLinkCode(context, accountId, typed.code);
    if (!checked.ok) return checked;
    // The code was right, so this was no failure.
    await withdrawAttempt(context.db, checked.counted.attempt, checked.counted.key);
    if (checked.recoveryCodes) newCodes = { recoveryCodes: checked.recoveryCodes };
  }
  const [account] = await context.db
    .select({ email: accounts.email })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  if (!account) return { ok: false, error: 'expired' };
  // Without the request's cookies: the passkey is for the link's account, whoever may be signed in
  // on this device.
  const { headers, response } = await accountRecovering.run({ id: accountId, ...account }, () =>
    context.auth.api.generatePasskeyRegistrationOptions({
      headers: new Headers(),
      returnHeaders: true,
    }),
  );
  const internal = await context.auth.$context;
  // As the library's own challenge, by the system's clock, which its clean-up goes by.
  const expiresAt = Temporal.Now.instant().add(challengeLifetime);
  await internal.internalAdapter.createVerificationValue({
    identifier: recoveryChallengeId(response.challenge),
    value: recoveryChallengeValue(accountId, token, link.byCode || typed.code !== undefined),
    expiresAt: new Date(expiresAt.epochMilliseconds),
  });
  return { ok: true, options: response, cookies: cookiesFrom(headers), ...newCodes };
}

/** What the browser sends back once it has made a passkey: WebAuthn's JSON form (CODE-12). */
const newPasskey = v.object({
  response: v.looseObject({ response: v.looseObject({ clientDataJSON: v.string() }) }),
});

type RecoverResult =
  | ({ ok: true } & NewCodes)
  /** The link was used already, has expired, or never was one. */
  | { ok: false; error: 'expired' }
  /** Two-factor was turned on since the challenge was given, so a code is needed now. */
  | { ok: false; error: 'needs-code' }
  /** Not a passkey made for the challenge this link was given, or the challenge expired. */
  | { ok: false; error: 'failed' };

/** Why nothing was registered, thrown so that the transaction keeps nothing. */
class NotRecovered extends Error {
  constructor(readonly reason: Extract<RecoverResult, { ok: false }>['error']) {
    super(`Not recovered: ${reason}`);
  }
}

/**
 * Registers the passkey the browser made for a challenge of `recoveryPasskeyOptions`, with the same
 * reset link, or the recovery code in its place (ADR-0030 §1), which it uses up (ADR-0010 §8). It
 * ends every session of the account and a change of its address under way, and e-mails the member,
 * as a new password does; nobody is signed in by it. A link by e-mail also undoes a recovery with a
 * code of the last 7 days (ADR-0030 §2). It is all one change: if it fails, the link and the
 * sessions stay, and no passkey is kept.
 */
export async function recoverWithPasskey(
  context: PasskeysContext,
  token: string | undefined,
  headers: Headers,
  input: unknown,
  client: Pick<Client, 'userAgent' | 'browser'>,
): Promise<RecoverResult> {
  const link = await linkAccount(context, token);
  if (!token || !link) return { ok: false, error: 'expired' };
  const { accountId, byCode } = link;
  const parsed = v.safeParse(newPasskey, input);
  const challenge = parsed.success && challengeOf(parsed.output.response.response.clientDataJSON);
  if (!challenge) return { ok: false, error: 'failed' };
  const internal = await context.auth.$context;
  // Used up whatever comes of it, as the library's own challenge is.
  const bound = await internal.internalAdapter.consumeVerificationValue(
    recoveryChallengeId(challenge),
  );
  const withCode = bound?.value === recoveryChallengeValue(accountId, token, true);
  if (!withCode && bound?.value !== recoveryChallengeValue(accountId, token, false)) {
    return { ok: false, error: 'failed' };
  }
  let newCodes: NewCodes;
  try {
    newCodes = await context.db.transaction(async (tx) => {
      await forgetEmailChanges(tx, accountId);
      // From here on no session starts, and a change that puts one in place of another is done.
      const { totp } = await holdAccount(tx, accountId);
      if (totp && !withCode) throw new NotRecovered('needs-code');
      // The library works through this transaction too.
      const auth = createAuth({ db: tx, ...librarySettings(context.auth), clearExpired: false });
      const codes = byCode
        ? await redeemCode(tx, auth, token, accountId, context)
        : await undoRecovery(tx, context, accountId);
      const { internalAdapter } = await auth.$context;
      const used = await internalAdapter.consumeVerificationValue(resetLinkId(token));
      if (used?.value !== accountId) throw new NotRecovered('expired');
      await tx.delete(sessions).where(eq(sessions.userId, accountId));
      let added: { id: string };
      try {
        added = await accountRecovering.run({ id: accountId }, () =>
          auth.api.verifyPasskeyRegistration({
            headers: challengeHeaders(headers, client),
            body: { response: parsed.output.response },
          }),
        );
      } catch (error) {
        if (!isAPIError(error)) throw error;
        throw new NotRecovered('failed');
      }
      await tx.update(passkeys).set(deviceOf(client.userAgent)).where(eq(passkeys.id, added.id));
      await queueAccountEmail(
        tx,
        context.queue,
        accountId,
        byCode ? 'recovered-with-code' : 'passkey-recovered',
      );
      // Signing in here next brings no second e-mail (ADR-0010 §2, clarification).
      await knowOnlyThisBrowser({ ...context, db: tx }, accountId, client);
      return codes;
    });
  } catch (error) {
    if (error instanceof NotRecovered) return { ok: false, error: error.reason };
    if (error instanceof AccountGone || error instanceof CodeUsed) {
      return { ok: false, error: 'expired' };
    }
    throw error;
  }
  return { ok: true, ...newCodes };
}
