import {
  accountEmails,
  accounts,
  countAllowed,
  refusedBy,
  unsubscribeTokens,
  verifications,
} from '@householdr/db';
import { and, eq, ne } from 'drizzle-orm';
import * as v from 'valibot';
import {
  emailAllowances,
  forgetEmailChanges,
  queueEmailChangedEmail,
  startEmailChange,
} from './account-emails';
import type { CounterKey } from './counter-keys';
import { checkFactor, type Factor, type FactorFailure } from './factor';
import { whileSignedIn } from './holds';
import { emailChangeLinkId } from './links';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';
import type { SignInContext } from './sign-in';
import { signUpRequest } from './sign-up';

/** What changing the e-mail address needs from the app. */
export type EmailChangeContext = Pick<
  PasswordResetContext,
  'auth' | 'db' | 'clock' | 'counterKey' | 'queue'
>;

/**
 * Requests to change one account's address: 3 an hour and 12 a day, whatever the addresses, so one
 * account can't mail many strangers (ADR-0017 §5, clarification).
 */
const changeAllowances = (counterKey: CounterKey, accountId: string) => [
  {
    key: counterKey('email-changes:hour', accountId),
    max: 3,
    window: Temporal.Duration.from({ hours: 1 }),
  },
  {
    key: counterKey('email-changes:day', accountId),
    max: 12,
    window: Temporal.Duration.from({ hours: 24 }),
  },
];

export type EmailChangeRequestResult =
  /** The address as it is kept: trimmed, in lower case. */
  | { ok: true; email: string }
  | { ok: false; error: 'invalid' }
  /** It is the account's address already. */
  | { ok: false; error: 'same' }
  | FactorFailure
  /** The account asked too often: try again later (ADR-0017 §5, clarification). */
  | { ok: false; error: 'later' };

/**
 * Asks to make `input.email` the address of the session's account (ADR-0010 §1, §2, ADR-0018 §2),
 * with one of its factors (ADR-0028 §3). The new address gets a link that makes the change, within the limit
 * on e-mails to it, and the account within its limit on requests (ADR-0017 §5, clarifications);
 * until the link is used the account keeps its address. An address that has an account, or is over
 * its limit, gets nothing. The answer is the same, and so is what the account then holds: every
 * request replaces its older link at once, so neither shows whether an address has one (ADR-0010
 * §2).
 * A managed account is refused: taking one over has rules of its own (`requestTakeOver`).
 */
export async function requestEmailChange(
  context: EmailChangeContext,
  session: Session,
  input: unknown,
  factor: Factor,
): Promise<EmailChangeRequestResult> {
  const parsed = v.safeParse(signUpRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const checked = await checkFactor(context, session, 'email', factor);
  if (!checked.ok) return checked;
  return sendAddressLink(context, session, parsed.output.email);
}

/**
 * Sends `email` the link that makes it the address of the session's account, once the request for it
 * is allowed, within the limits and with the one answer of `requestEmailChange`.
 */
export function sendAddressLink(
  context: EmailChangeContext,
  session: Session,
  email: string,
): Promise<EmailChangeRequestResult> {
  const now = context.clock.now();
  return whileSignedIn(context, session, async (tx, hold): Promise<EmailChangeRequestResult> => {
    const [owner] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, email));
    if (owner?.id === session.accountId) return { ok: false, error: 'same' };
    // Counted for any other address, so the answer is the same whether it has an account.
    if (!(await countAllowed(tx, changeAllowances(context.counterKey, session.accountId), now))) {
      return { ok: false, error: 'later' };
    }
    const allowances = emailAllowances(context.counterKey, email);
    const send = !owner && (await countAllowed(tx, allowances, now));
    await startEmailChange(tx, context, { accountId: session.accountId, email, send });
    await hold();
    return { ok: true, email };
  });
}

/** The account and the new address of the link with `token`, if it still works. */
export async function emailChangeLink(
  context: Pick<SignInContext, 'auth' | 'clock'>,
  token: string | undefined,
): Promise<{ id: string; accountId: string; email: string } | null> {
  if (!token || token.length > 256) return null;
  const internal = await context.auth.$context;
  const link = await internal.internalAdapter.findVerificationValue(emailChangeLinkId(token));
  if (!link || link.expiresAt.getTime() <= context.clock.now().epochMilliseconds) return null;
  const space = link.value.indexOf(' ');
  if (space < 0) return null;
  return { id: link.id, accountId: link.value.slice(0, space), email: link.value.slice(space + 1) };
}

type EmailChangeLinkState =
  | { ok: true; email: string }
  /** The link was used already, has expired, or never was one, or the session ended meanwhile. */
  | { ok: false; error: 'expired' }
  /** The link was made for another account than the session's, which it leaves alone. */
  | { ok: false; error: 'other-account' };

/**
 * The new address the link with `token` confirms for the session's account, if it still works: it
 * was never used and is under 30 minutes old. Only someone who reads that address holds the link,
 * and only the account it was made for, signed in, can use it (ADR-0017 §2).
 */
export async function emailChangeAddress(
  context: Pick<SignInContext, 'auth' | 'clock'>,
  session: Session,
  token: string | undefined,
): Promise<EmailChangeLinkState> {
  const link = await emailChangeLink(context, token);
  if (!link) return { ok: false, error: 'expired' };
  if (link.accountId !== session.accountId) return { ok: false, error: 'other-account' };
  return { ok: true, email: link.email };
}

export type EmailChangeResult =
  | EmailChangeLinkState
  /** The address has an account by now, which may be this one. */
  | { ok: false; error: 'taken' };

/**
 * Makes the address the link with `token` was sent to the address of the session's account, once
 * (ADR-0010 §1, §2). A link of another account changes nothing and keeps working (ADR-0017 §2).
 * The previous address is told, in the same transaction, without the new one, and the change is
 * one-way (ADR-0028 §1, ADR-0014 §2). The reset and unsubscribe links sent to it stop working
 * (ADR-0010 §1, §8, ADR-0018 §2). A taken address keeps the link. Sessions stay signed in, as after
 * setting a password.
 */
export async function confirmEmailChange(
  context: Pick<PasswordResetContext, 'auth' | 'db' | 'clock' | 'queue'>,
  session: Session,
  token: string | undefined,
): Promise<EmailChangeResult> {
  const link = await emailChangeLink(context, token);
  if (!link) return { ok: false, error: 'expired' };
  if (link.accountId !== session.accountId) return { ok: false, error: 'other-account' };
  const at = new Date(context.clock.now().epochMilliseconds);
  try {
    const result = await confirmed(context, session, link, at);
    if (!result.ok && result.error === 'factor') return { ok: false, error: 'expired' };
    return result;
  } catch (error) {
    // Signed up with, or confirmed for another account, in the meantime. The link is kept, and
    // gives the same answer again.
    if (refusedBy(error, 'accounts_email_unique')) return { ok: false, error: 'taken' };
    throw error;
  }
}

/**
 * Uses `link` up and makes its address its account's, in one transaction. The links that went to
 * the previous address stop working with it: its reader may no longer reset the password (ADR-0010
 * §1, §8) or turn the account's e-mails off (ADR-0018 §2).
 */
function confirmed(
  context: Pick<PasswordResetContext, 'db' | 'queue'>,
  session: Session,
  link: { id: string; accountId: string; email: string },
  at: Date,
) {
  return whileSignedIn(context, session, async (tx, hold) => {
    // Its e-mail first, if that waits to be sent again: whoever needs both takes them in this order.
    await tx
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.id, link.id))
      .for('update');
    // Held from here on: a second confirmation of the link, which read it before this one used it
    // up, waits for this one and then finds it gone.
    const [held] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(eq(verifications.id, link.id))
      .for('update');
    if (!held) return { ok: false, error: 'expired' } as const;
    // Taken by another account meanwhile: the link is kept, and gives the same answer again.
    const [taken] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.email, link.email), ne(accounts.id, link.accountId)));
    if (taken) return { ok: false, error: 'taken' } as const;
    const [account] = await tx
      .select({ email: accounts.email, managed: accounts.managed })
      .from(accounts)
      .where(eq(accounts.id, link.accountId));
    // That of a managed account takes it over (`takeOver`).
    if (!account || account.managed) return { ok: false, error: 'expired' } as const;
    // Used up here.
    await forgetEmailChanges(tx, link.accountId);
    await tx
      .update(accounts)
      .set({ email: link.email, emailVerified: true, updatedAt: at })
      .where(eq(accounts.id, link.accountId));
    // After the account's own change, which takes the stronger hold on it.
    await hold();
    await tx
      .delete(verifications)
      .where(
        and(eq(verifications.purpose, 'password-reset'), eq(verifications.value, link.accountId)),
      );
    await tx.delete(unsubscribeTokens).where(eq(unsubscribeTokens.accountId, link.accountId));
    await queueEmailChangedEmail(tx, context.queue, link.accountId, account.email);
    return { ok: true, email: link.email } as const;
  });
}
