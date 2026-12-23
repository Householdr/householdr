import { timingSafeEqual } from 'node:crypto';
import { mayTurnOffTwoFactor } from '@householdr/application';
import { accounts, forgetCount, twoFactors, type Transaction } from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { generateRandomString, symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { accountHasPassword } from './account';
import { queueAccountEmail } from './account-emails';
import { createAuth, type Auth } from './auth';
import { cookiesFrom, type Cookie } from './cookies';
import { checkFactor, type Factor, type FactorFailure } from './factor';
import { holdAccount, whileSignedIn } from './holds';
import type { PasskeysContext } from './passkeys';
import { currentSession, type Session } from './sessions';
import { appCode, useAppCode } from './two-factor-sign-in';

/**
 * What turning two-factor on and off needs from the app: the same as changing passkeys, which
 * asks for a factor too (ADR-0028 §3).
 */
export type TwoFactorContext = PasskeysContext;

/** What the authenticator app is set up with: a QR code of `uri`, or `key` typed in. */
export interface TwoFactorSetup {
  /** An `otpauth://` URI, with the secret in it. */
  uri: string;
  /** The secret, in the base-32 form apps take. */
  key: string;
}

/** The name apps show the account under, with its e-mail address. */
const issuer = 'Householdr';

/** RFC 4648's base-32 alphabet, which `otpauth://` URIs and apps use for secrets. */
const base32Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes: Uint8Array) {
  let text = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += base32Alphabet.charAt((value >>> bits) & 31);
    }
  }
  if (bits > 0) text += base32Alphabet.charAt((value << (5 - bits)) & 31);
  return text;
}

/**
 * The app's setup for `secret`, as the library would make it: six digits every 30 seconds,
 * under the account's e-mail address.
 */
function setupFor(secret: string, email: string): TwoFactorSetup {
  const key = base32(new TextEncoder().encode(secret));
  const query = new URLSearchParams({ secret: key, issuer, digits: '6', period: '30' });
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return { uri: `otpauth://totp/${label}?${query.toString()}`, key };
}

/** Ten recovery codes such as `k3x9a-p2m7q`: lower-case letters and digits, easy to type. */
const newRecoveryCodes = () =>
  Array.from({ length: 10 }, () => {
    const code = generateRandomString(10, 'a-z', '0-9');
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });

/**
 * Encrypts `data` as the library's two-factor plugin does, with the current TOTP key (ADR-0017
 * §7), so the plugin can read it back.
 */
async function encrypt(auth: Auth, data: string) {
  const { secretConfig } = await auth.$context;
  return symmetricEncrypt({ key: secretConfig, data });
}

/** The library as `auth` is set up, with everything it reads and writes inside `tx`. */
async function authWithin(auth: Auth, tx: Transaction) {
  const { baseURL, secret } = auth.options;
  const { secretConfig } = await auth.$context;
  if (typeof baseURL !== 'string' || !secret || typeof secretConfig === 'string') {
    throw new Error('The library has no base URL, secret or TOTP keys.');
  }
  const totpKeys = { current: secretConfig.currentVersion, keys: secretConfig.keys };
  return createAuth({ db: tx, baseUrl: baseURL, secret, totpKeys });
}

/** The account's e-mail address and whether it has a password: two-factor is for those only. */
async function accountOf(context: Pick<TwoFactorContext, 'db'>, session: Session) {
  const [account] = await context.db
    .select({ email: accounts.email, on: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, session.accountId));
  if (!account) throw new Error('A session without an account.');
  return { ...account, password: await accountHasPassword(context, session) };
}

/**
 * The account's two-factor, as the security page shows it, or null for an account without a
 * password: its passkeys are two factors already, so it is offered nothing (ADR-0010 §2).
 */
export async function accountTwoFactor(
  context: Pick<TwoFactorContext, 'db'>,
  session: Session,
): Promise<{ on: boolean } | null> {
  const account = await accountOf(context, session);
  return account.password ? { on: account.on } : null;
}

/**
 * Whether the instance can offer two-factor: its operator set the TOTP keys that encrypt its secrets
 * (ADR-0017 §7). Without them nobody can turn it on; whoever has it on is still asked for a code.
 */
export async function offersTwoFactor({ auth }: Pick<TwoFactorContext, 'auth'>): Promise<boolean> {
  const { secretConfig } = await auth.$context;
  return typeof secretConfig !== 'string' && secretConfig.keys.has(secretConfig.currentVersion);
}

/** The instance has no TOTP keys, so it doesn't offer two-factor. */
interface NotOffered {
  ok: false;
  error: 'not-offered';
}

type StartResult =
  | { ok: true; setup: TwoFactorSetup }
  /** Only an account with a password, and two-factor off, can turn it on. */
  | { ok: false; error: 'unavailable' }
  | NotOffered;

/**
 * Starts turning two-factor on: a new secret for an authenticator app, kept encrypted and unused
 * until a code from the app shows it was set up right (`finishTwoFactor`). Starting again replaces
 * a setup that was never finished. It asks for no factor: it changes nothing of how the account
 * signs in, and finishing does ask for one (ADR-0028 §3). So it never touches two-factor that is on:
 * it finds whether it is on while holding the account, as turning it off does, and replaces only a
 * secret that no code has taken yet.
 */
export async function startTwoFactor(
  context: TwoFactorContext,
  session: Session,
): Promise<StartResult> {
  if (!(await offersTwoFactor(context))) return { ok: false, error: 'not-offered' };
  const account = await accountOf(context, session);
  if (!account.password) return { ok: false, error: 'unavailable' };
  // As long and as random as the library's own.
  const secret = generateRandomString(32);
  const row = {
    secret: await encrypt(context.auth, secret),
    // The recovery codes come once the setup is finished.
    backupCodes: await encrypt(context.auth, '[]'),
    verified: false,
  };
  const started = await context.db.transaction(async (tx) => {
    // Finishing holds the account too, so this waits for one that is turning it on.
    const { totp } = await holdAccount(tx, session.accountId);
    if (totp) return [];
    return tx
      .insert(twoFactors)
      .values({ userId: session.accountId, ...row })
      .onConflictDoUpdate({
        target: twoFactors.userId,
        set: { ...row, updatedAt: new Date() },
        // Two-factor finished all the same: its secret and codes stay as they are.
        setWhere: eq(twoFactors.verified, false),
      })
      .returning({ userId: twoFactors.userId });
  });
  if (started.length === 0) return { ok: false, error: 'unavailable' };
  return { ok: true, setup: setupFor(secret, account.email) };
}

/** The setup started for the account and not finished yet, if there is one. */
async function unfinishedSetup(
  context: { auth: Auth; db: TwoFactorContext['db'] | Transaction },
  session: Session,
) {
  const [row] = await context.db
    .select({ secret: twoFactors.secret, email: accounts.email })
    .from(twoFactors)
    .innerJoin(accounts, eq(accounts.id, twoFactors.userId))
    .where(and(eq(twoFactors.userId, session.accountId), eq(twoFactors.verified, false)));
  if (!row) return null;
  const { secretConfig } = await context.auth.$context;
  return setupFor(await symmetricDecrypt({ key: secretConfig, data: row.secret }), row.email);
}

/**
 * Whether `key` is the one of `setup`: the page that finishes a setup has to have shown it. Without
 * this, a session alone could ask for the secret of a setup the person started elsewhere, or have
 * them scan one it started itself (ADR-0028 §3).
 */
function shows(setup: TwoFactorSetup, key: unknown) {
  if (typeof key !== 'string') return false;
  const [own, sent] = [Buffer.from(setup.key), Buffer.from(key)];
  return own.length === sent.length && timingSafeEqual(own, sent);
}

type FinishResult =
  /** On: the recovery codes, shown this once, and the session that replaced this one, with its cookie. */
  | { ok: true; recoveryCodes: string[]; session: Session; cookies: Cookie[] }
  /**
   * The code isn't the app's: the setup, to try again. Not `incorrect`, which is the factor's
   * password.
   */
  | { ok: false; error: 'setup-code'; setup: TwoFactorSetup }
  /** The factor wasn't taken: with the setup, to try again (ADR-0028 §3). */
  | (FactorFailure & { setup: TwoFactorSetup })
  /**
   * The setup the page showed doesn't wait to be finished: it was finished, or another was started
   * since. The same whether or not another waits, so a session without its key learns nothing of it,
   * and for a session that ended in the meantime.
   */
  | { ok: false; error: 'setup-gone' }
  | NotOffered;

/**
 * Finishes turning two-factor on, with one of the account's factors (ADR-0028 §3), the key of the
 * setup the page showed, and a code from the app that was set up with it, which the library checks:
 * from then on, a password sign-in asks for a code too, and the library starts a new session in
 * place of this one. The code works once, as one at sign-in does. It makes ten recovery codes, shown
 * this once, and e-mails the member that two-factor was turned on, in one change (ADR-0010 §2,
 * ADR-0014 §2, §7).
 */
export async function finishTwoFactor(
  context: TwoFactorContext,
  session: Session,
  headers: Headers,
  input: { key?: unknown; code?: unknown },
  factor: Factor,
): Promise<FinishResult> {
  if (!(await offersTwoFactor(context))) return { ok: false, error: 'not-offered' };
  const setup = await unfinishedSetup(context, session);
  if (!setup || !shows(setup, input.key)) return { ok: false, error: 'setup-gone' };
  // Before the code: the library turns two-factor on as soon as it takes one.
  const checked = await checkFactor(context, session, 'two-factor-on', factor);
  if (!checked.ok) return { ...checked, setup };
  const code = v.safeParse(appCode, input.code);
  if (!code.success) return { ok: false, error: 'setup-code', setup };
  const finished = await whileSignedIn(context, session, async (tx, hold) => {
    // Held from before the library reads the secret until it is on: a start in another tab can't put
    // a new secret there in between, which the library would then turn on without the app having it.
    await holdAccount(tx, session.accountId);
    await hold();
    // The library works through this transaction too, so it doesn't wait for the hold.
    const auth = await authWithin(context.auth, tx);
    const held = await unfinishedSetup({ auth, db: tx }, session);
    if (!held || !shows(held, input.key)) return { ok: false, error: 'setup-gone' } as const;
    // Works once, as at sign-in (ADR-0010 §2): marked before the library checks it, and refused if it
    // was marked already.
    const used = await useAppCode({ ...context, db: tx }, session.accountId, code.output);
    if (!used) return { ok: false, error: 'setup-code', setup: held } as const;
    let set: Headers;
    try {
      ({ headers: set } = await auth.api.verifyTOTP({
        body: { code: code.output },
        headers,
        returnHeaders: true,
      }));
    } catch (error) {
      if (isAPIError(error) && error.body?.code === 'INVALID_CODE') {
        // Returning keeps what this transaction wrote, and a wrong code isn't a used one.
        await forgetCount(tx, used);
        return { ok: false, error: 'setup-code', setup: held } as const;
      }
      throw error;
    }
    const cookies = cookiesFrom(set);
    const replaced = await currentSession(
      auth,
      new Headers({
        cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
      }),
    );
    if (!replaced.session) throw new Error('The library started no session in place of this one.');
    const recoveryCodes = newRecoveryCodes();
    const backupCodes = await encrypt(auth, JSON.stringify(recoveryCodes));
    await tx
      .update(twoFactors)
      .set({ backupCodes, updatedAt: new Date() })
      .where(eq(twoFactors.userId, session.accountId));
    await queueAccountEmail(tx, context.queue, session.accountId, 'two-factor-on');
    return { ok: true, recoveryCodes, session: replaced.session, cookies } as const;
  });
  if (!finished.ok && finished.error === 'factor') return { ok: false, error: 'setup-gone' };
  return finished;
}

type TurnOffResult =
  | { ok: true }
  | FactorFailure
  /** A head without a passkey keeps it on, to keep two factors (ADR-0010 §3). */
  | { ok: false; error: 'head' };

/**
 * Turns two-factor off, with one of the account's factors (ADR-0028 §3): a password signs in on its
 * own again, the secret and recovery codes are deleted, and the member is e-mailed, in one change
 * (ADR-0010 §2, ADR-0014 §2, §7). A head without a passkey is refused, since their account must keep
 * two factors (§3).
 */
export async function turnOffTwoFactor(
  context: TwoFactorContext,
  session: Session,
  factor: Factor,
): Promise<TurnOffResult> {
  const checked = await checkFactor(context, session, 'two-factor-off', factor);
  if (!checked.ok) return checked;
  return whileSignedIn(context, session, async (tx, hold) => {
    const { totp } = await holdAccount(tx, session.accountId);
    await hold();
    // Already off: nothing changes, and nobody is e-mailed again.
    if (!totp) return { ok: true } as const;
    if (!(await mayTurnOffTwoFactor(session.accountId, tx))) {
      return { ok: false, error: 'head' } as const;
    }
    await tx.delete(twoFactors).where(eq(twoFactors.userId, session.accountId));
    await tx
      .update(accounts)
      .set({ twoFactorEnabled: false, updatedAt: new Date() })
      .where(eq(accounts.id, session.accountId));
    await queueAccountEmail(tx, context.queue, session.accountId, 'two-factor-off');
    return { ok: true } as const;
  });
}

type RecoveryCodesResult =
  /** The new codes, shown this once; the old ones no longer work. */
  | { ok: true; recoveryCodes: string[] }
  | FactorFailure
  /** Two-factor is off, so there are no recovery codes to replace. */
  | { ok: false; error: 'off' }
  | NotOffered;

/**
 * Replaces the recovery codes with ten new ones, with one of the account's factors (ADR-0028 §3),
 * shown this once, and e-mails the member that they changed, in one change (ADR-0010 §2, ADR-0014
 * §2, §7). A recovery code given as the factor is used up, and the new ones replace the rest.
 */
export async function replaceRecoveryCodes(
  context: TwoFactorContext,
  session: Session,
  factor: Factor,
): Promise<RecoveryCodesResult> {
  if (!(await offersTwoFactor(context))) return { ok: false, error: 'not-offered' };
  const checked = await checkFactor(context, session, 'recovery-codes', factor);
  if (!checked.ok) return checked;
  const recoveryCodes = newRecoveryCodes();
  const backupCodes = await encrypt(context.auth, JSON.stringify(recoveryCodes));
  return whileSignedIn(context, session, async (tx, hold) => {
    await holdAccount(tx, session.accountId);
    await hold();
    const replaced = await tx
      .update(twoFactors)
      .set({ backupCodes, updatedAt: new Date() })
      .where(and(eq(twoFactors.userId, session.accountId), eq(twoFactors.verified, true)))
      .returning({ id: twoFactors.id });
    if (replaced.length === 0) return { ok: false, error: 'off' } as const;
    await queueAccountEmail(tx, context.queue, session.accountId, 'recovery-codes-changed');
    return { ok: true, recoveryCodes } as const;
  });
}
