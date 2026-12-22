import { accounts, countAllowed, verifications } from '@householdr/db';
import { eq } from 'drizzle-orm';
import * as v from 'valibot';
import { emailAllowances, queueAddressChangeEmail } from './account-emails';
import { emailChangeLinkId } from './links';
import { signedInRecently } from './passkeys';
import type { PasswordResetContext } from './password-reset';
import type { Session } from './sessions';
import type { SignInContext } from './sign-in';

/** What changing the e-mail address needs from the app. */
export type EmailChangeContext = Pick<
  PasswordResetContext,
  'db' | 'clock' | 'counterKey' | 'queue'
>;

/** What the form asking for a new address sends (CODE-12), written as sign-up writes one. */
const emailChangeRequest = v.object({
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
});

type EmailChangeRequestResult =
  /** The address as it is kept: trimmed, in lower case. */
  | { ok: true; email: string }
  | { ok: false; error: 'invalid' }
  /** It is the account's address already. */
  | { ok: false; error: 'same' }
  /** The sign-in isn't recent: the person confirms it is them first (ADR-0010 §6). */
  | { ok: false; error: 'confirm' };

/**
 * Asks to make `input.email` the address of the session's account (ADR-0010 §1, §2, ADR-0018 §2),
 * after a recent sign-in (§6). The new address gets a link that makes the change, within the limit
 * on e-mails to it (ADR-0017 §5, clarification); until it is opened the account keeps its address.
 * An address that has an account gets nothing, and the answer is the same, so it never shows
 * whether an address has one (ADR-0010 §2).
 */
export async function requestEmailChange(
  context: EmailChangeContext,
  session: Session,
  input: unknown,
): Promise<EmailChangeRequestResult> {
  const parsed = v.safeParse(emailChangeRequest, input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  if (!(await signedInRecently(context, session))) return { ok: false, error: 'confirm' };
  const { email } = parsed.output;
  const now = context.clock.now();
  return context.db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, email));
    if (owner?.id === session.accountId) return { ok: false, error: 'same' } as const;
    if (owner) return { ok: true, email } as const;
    if (await countAllowed(tx, emailAllowances(context.counterKey, email), now)) {
      await queueAddressChangeEmail(tx, context.queue, session.accountId, 'email-change', email);
    }
    return { ok: true, email } as const;
  });
}

/** The account and the new address of the link with `token`, if it still works. */
async function emailChangeLink(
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

/**
 * The new address the link with `token` confirms, if it still works: it was never used and is under
 * 30 minutes old. Null otherwise. Only someone who reads that address holds the link.
 */
export async function emailChangeAddress(
  context: Pick<SignInContext, 'auth' | 'clock'>,
  token: string | undefined,
): Promise<string | null> {
  return (await emailChangeLink(context, token))?.email ?? null;
}

type EmailChangeResult =
  | { ok: true; email: string }
  /** The link was used already, has expired, or never was one. */
  | { ok: false; error: 'expired' }
  /** The address has an account by now, which may be this one. */
  | { ok: false; error: 'taken' };

/**
 * Makes the address the link with `token` was sent to the address of its account, once
 * (ADR-0010 §1, §2). The previous address is told, in the same transaction, without the new one
 * (ADR-0014 §2, ADR-0018 §2). Sessions stay signed in, as after setting a password.
 */
export async function confirmEmailChange(
  context: Pick<PasswordResetContext, 'auth' | 'db' | 'clock' | 'queue'>,
  token: string | undefined,
): Promise<EmailChangeResult> {
  const link = await emailChangeLink(context, token);
  if (!link) return { ok: false, error: 'expired' };
  const at = new Date(context.clock.now().epochMilliseconds);
  return context.db.transaction(async (tx) => {
    // Used up here, so a second use finds nothing.
    const used = await tx
      .delete(verifications)
      .where(eq(verifications.id, link.id))
      .returning({ id: verifications.id });
    if (used.length === 0) return { ok: false, error: 'expired' } as const;
    const [account] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, link.accountId));
    if (!account) return { ok: false, error: 'expired' } as const;
    const [taken] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, link.email));
    if (taken) return { ok: false, error: 'taken' } as const;
    await tx
      .update(accounts)
      .set({ email: link.email, emailVerified: true, updatedAt: at })
      .where(eq(accounts.id, link.accountId));
    await queueAddressChangeEmail(
      tx,
      context.queue,
      link.accountId,
      'email-changed',
      account.email,
    );
    return { ok: true, email: link.email } as const;
  });
}
