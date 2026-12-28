import type { BreachCheck } from '@householdr/adapters';
import {
  accountCode,
  recoveryWait,
  type Clock,
  type CodeBeside,
  type Logger,
} from '@householdr/application';
import {
  accounts,
  countAllowed,
  credentials,
  forgetCount,
  withdrawAttempt,
  type CountedAttempt,
  type Database,
  type JobQueue,
  type Transaction,
} from '@householdr/db';
import { isAPIError } from 'better-auth/api';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import {
  emailAllowances,
  forgetEmailChanges,
  librarySettings,
  queueAccountEmail,
} from './account-emails';
import { createAuth } from './auth';
import { CodeUsed, redeemCode, setSinceRecovery, undoRecovery } from './code-recovery';
import { AccountGone, holdAccount } from './holds';
import { codeLinkId, passwordResetInTheMaking, resetLinkId } from './links';
import { passwordBreached, passwordLengthProblem } from './new-password';
import { giveFirstRecoveryCodes, type NewCodes } from './recovery-codes';
import { endSessions } from './sessions';
import type { Client, SignInContext } from './sign-in';
import { knowOnlyThisBrowser } from './known-browsers';
import { checkOwnCode } from './two-factor-codes';
import { countCodeAttempt, eitherCode } from './two-factor-sign-in';
import { hasNoWayIn } from './ways-in';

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
      // A managed account has no password, and its address is never mailed (ADR-0010 §7).
      .where(and(eq(accounts.email, email), eq(accounts.managed, false)));
    if (!account) return;
    const allowances = emailAllowances(context.counterKey, email);
    if (!(await countAllowed(tx, allowances, context.clock.now()))) return;
    await queueAccountEmail(tx, context.queue, account.id, 'password-reset');
  });
  return { ok: true };
}

/** What a new password or passkey is set with: a link from an e-mail, or a recovery code. */
export interface ResetLink {
  accountId: string;
  /** Whether a recovery code came with the address, so no other code is needed (ADR-0030 §1). */
  byCode: boolean;
}

/**
 * The account of the reset link with `token`, if the link still works: it was never used and is
 * under 30 minutes old (ADR-0010 §8); or of the recovery code the token was given for (ADR-0030
 * §1). The link stays as it is.
 */
export async function linkAccount(
  context: Pick<SignInContext, 'auth' | 'clock'>,
  token: string | undefined,
): Promise<ResetLink | null> {
  if (!token || token.length > 256) return null;
  const { internalAdapter } = await context.auth.$context;
  const find = async (id: string) => {
    const link = await internalAdapter.findVerificationValue(id);
    const works = link && link.expiresAt.getTime() > context.clock.now().epochMilliseconds;
    return works ? link.value : null;
  };
  const emailed = await find(resetLinkId(token));
  if (emailed) return { accountId: emailed, byCode: false };
  const [accountId] = (await find(codeLinkId(token)))?.split(' ') ?? [];
  return accountId ? { accountId, byCode: true } : null;
}

/**
 * What the reset link with `token` is for and asks for, if it still works, so a page can say before
 * a new password is typed: its account's address, where the link was e-mailed, whether a code is
 * needed too and which (ADR-0037 §1), and whether it undoes a recovery with a code (ADR-0030 §2).
 * They show only to someone who holds a link that works. Null for a link that doesn't.
 */
export async function resetLink(
  context: Pick<SignInContext, 'auth' | 'db' | 'clock'>,
  token: string | undefined,
): Promise<{ email: string; code: CodeBeside | null; undoes: boolean } | null> {
  const link = await linkAccount(context, token);
  if (!link) return null;
  const [account] = await context.db
    .select({ email: accounts.email })
    .from(accounts)
    .where(eq(accounts.id, link.accountId));
  if (!account) return null;
  const undoes = !link.byCode && (await recoveryWait(context, link.accountId)) !== null;
  return { ...account, code: await codeForLink(context, link), undoes };
}

/**
 * Which code the link needs beside it (ADR-0037 §1): what the account's ways of signing in ask for.
 * Not one that a recovery code was given for, and one that undoes a recovery only asks with
 * two-factor on, as whoever recovered may have the codes (ADR-0030 §2).
 */
export async function codeForLink(
  context: { db: Database | Transaction; clock: Clock },
  { accountId, byCode }: ResetLink,
): Promise<CodeBeside | null> {
  if (byCode) return null;
  const code = await accountCode(context.db, accountId);
  if (code === 'recovery' && (await recoveryWait(context, accountId))) return null;
  return code;
}

/** Why what a reset link does wasn't done, for want of a right code (ADR-0010 §8). */
export type LinkCodeFailure =
  /** The account has two-factor on or a passkey, and no code came (ADR-0037 §1). */
  | { ok: false; error: 'needs-code' }
  /** The code is wrong, used already, or not a code at all. */
  | { ok: false; error: 'incorrect-code' }
  /** Turned away unchecked, after repeated wrong codes (ADR-0010 §2, clarification). */
  | { ok: false; error: 'wait'; until: Temporal.Instant };

type LinkCode = v.InferOutput<typeof eitherCode>;

/**
 * The code that came with a reset link, not checked yet; none if the link needs none
 * (`codeForLink`). It is asked for only once the link is known to work, so it shows nothing to
 * anyone else.
 */
export async function linkCode(
  context: Pick<SignInContext, 'db' | 'clock'>,
  link: ResetLink,
  input: unknown,
): Promise<{ ok: true; code?: LinkCode } | LinkCodeFailure> {
  if (!(await codeForLink(context, link))) return { ok: true };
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
  context: SignInContext & { queue: JobQueue },
  accountId: string,
  code: LinkCode,
): Promise<
  ({ ok: true; counted: { key: string; attempt: CountedAttempt } } & NewCodes) | LinkCodeFailure
> {
  const { key, attempt } = await countCodeAttempt(context, accountId);
  if ('waitUntil' in attempt) return { ok: false, error: 'wait', until: attempt.waitUntil };
  let checked;
  try {
    checked = await checkOwnCode(context, accountId, code);
  } catch (error) {
    // It wasn't checked, so that was no failure. The error that came first is the one to report.
    await Promise.allSettled([withdrawAttempt(context.db, attempt.counted, key)]);
    throw error;
  }
  const { right, ...newCodes } = checked;
  if (!right) return { ok: false, error: 'incorrect-code' };
  return { ok: true, counted: { key, attempt: attempt.counted }, ...newCodes };
}

/** The link came to need a code while it was used, thrown so that the transaction keeps nothing. */
class CodeNeeded extends Error {}

export type NewPasswordResult =
  | ({ ok: true } & NewCodes)
  /** At least 12 characters and at most 128 (ADR-0010 §2). */
  | { ok: false; error: 'too-short' | 'too-long' }
  /** In a known breach (ADR-0010 §2). */
  | { ok: false; error: 'breached' }
  /** The link was used already, has expired, or never was one. */
  | ({ ok: false; error: 'expired' } & NewCodes)
  | LinkCodeFailure;

/**
 * Sets a new password with the token of a reset link (ADR-0010 §8). If the account has two-factor
 * on or a passkey, it also needs a code from the app or a recovery code (ADR-0037 §1). The code is
 * checked before the link is used or anything changes: a wrong one leaves the link working until it
 * expires, and counts towards the same waits as wrong codes at sign-in (§2, clarification); a right one works once, as at sign-in. The new password ends every session
 * of the account and a change of its address under way, uses up the recovery code that came in the
 * link's place (ADR-0030 §1), forgets the failed sign-ins of its e-mail
 * address and the wrong codes of the account, and e-mails the member that the password was changed.
 * A link by e-mail also undoes a recovery with a code of the last 7 days (§2). An account without
 * recovery codes gets ten with its first way in (§1).
 * All but the forgetting is one change: if it fails, the old password, the link and the sessions stay.
 */
export async function setNewPassword(
  context: PasswordResetContext,
  input: { token?: unknown; password?: unknown; code?: unknown },
  client: Pick<Client, 'browser'> = {},
): Promise<NewPasswordResult> {
  const token = typeof input.token === 'string' ? input.token : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (token.length === 0 || token.length > 256) return { ok: false, error: 'expired' };
  const length = passwordLengthProblem(password);
  if (length) return { ok: false, error: length };
  const link = await linkAccount(context, token);
  if (!link) return { ok: false, error: 'expired' };
  const { accountId, byCode } = link;
  const typed = await linkCode(context, link, input.code);
  if (!typed.ok) return typed;
  if (await passwordBreached(context, password)) return { ok: false, error: 'breached' };
  let counted: { key: string; attempt: CountedAttempt } | undefined;
  let newCodes: NewCodes = {};
  if (typed.code) {
    const checked = await checkLinkCode(context, accountId, typed.code);
    if (!checked.ok) return checked;
    ({ counted } = checked);
    if (checked.recoveryCodes) newCodes = { recoveryCodes: checked.recoveryCodes };
  }
  const reset: { account?: { id: string; email: string } } = {};
  try {
    const given = await context.db.transaction(async (tx) => {
      await forgetEmailChanges(tx, accountId);
      // From here on no session starts, and a change that puts one in place of another is done.
      await holdAccount(tx, accountId);
      // A passkey or two-factor may have come since, or the 7 days of a recovery may be over.
      if (!typed.code && (await codeForLink({ db: tx, clock: context.clock }, link))) {
        throw new CodeNeeded('The link needs a code by now.');
      }
      const first = await hasNoWayIn(tx, accountId);
      // The library works through this transaction too, and writes the password. A link that is gone
      // undoes all of it.
      const auth = createAuth({ db: tx, ...librarySettings(context.auth), clearExpired: false });
      const codes = byCode
        ? await redeemCode(tx, auth, token, accountId, context)
        : await undoRecovery(tx, context, accountId);
      await passwordResetInTheMaking.run(reset, () =>
        auth.api.resetPassword({ body: { token, newPassword: password } }),
      );
      await endSessions(tx, accountId);
      // The library leaves the time as it was, which undoing this goes by (ADR-0030 §2).
      if (byCode) {
        await tx
          .update(credentials)
          .set({
            updatedAt: setSinceRecovery(accountId, new Date(context.clock.now().epochMilliseconds)),
          })
          .where(eq(credentials.userId, accountId));
      }
      await queueAccountEmail(
        tx,
        context.queue,
        accountId,
        byCode ? 'recovered-with-code' : 'password-changed',
      );
      // Signing in here next brings no second e-mail (ADR-0010 §2, clarification).
      await knowOnlyThisBrowser({ ...context, db: tx }, accountId, client);
      return first ? { ...codes, ...(await giveFirstRecoveryCodes(tx, accountId)) } : codes;
    });
    newCodes = { ...newCodes, ...given };
  } catch (error) {
    // Whatever went wrong, the code was right: that was no failure.
    if (counted) await withdrawAttempt(context.db, counted.attempt, counted.key);
    if (error instanceof CodeNeeded) return { ok: false, error: 'needs-code' };
    // The link went in the meantime.
    const gone =
      error instanceof AccountGone ||
      error instanceof CodeUsed ||
      (isAPIError(error) && error.body?.code === 'INVALID_TOKEN');
    if (gone) return { ok: false, error: 'expired', ...newCodes };
    throw error;
  }
  const { account } = reset;
  if (!account) throw new Error('The library reset no password.');
  await forgetCount(context.db, context.counterKey('sign-in:email', account.email));
  await forgetCount(context.db, context.counterKey('sign-in:account', account.id));
  return { ok: true, ...newCodes };
}
