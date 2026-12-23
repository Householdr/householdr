import { randomBytes } from 'node:crypto';
import {
  accountEmails,
  accounts,
  queueJob,
  type AccountEmailKind,
  type Database,
  type JobQueue,
  type LinkKind,
  type Transaction,
  verifications,
} from '@householdr/db';
import { and, eq, like, lt } from 'drizzle-orm';
import type { Auth } from './auth';
import type { CounterKey } from './counter-keys';
import {
  emailChangeLinkId,
  emailChangeLinkValue,
  linkInTheMaking,
  signUpLinkId,
  type Link,
} from './links';
import type { SignInContext } from './sign-in';

/** What preparing and finishing an account e-mail needs from the app. */
export interface AccountEmailContext {
  auth: Auth;
  db: Database;
}

/** An account e-mail, ready to be written in the recipient's language and sent. */
export type AccountEmail =
  | {
      /**
       * A link to sign up (ADR-0010 §1, clarification), to choose a new password (§8), or to
       * confirm a new address for an account (§1, §2).
       */
      kind: LinkKind;
      to: string;
      /** A token link, made now: only its hash is stored (ADR-0014 §7, clarification). */
      link: string;
    }
  /**
   * A notice that a way of signing in changed: the password, which every recovery sends
   * (ADR-0010 §8), the e-mail address, to the previous one, a passkey, two-factor or its recovery
   * codes (§2).
   */
  | { kind: Exclude<AccountEmailKind, LinkKind | 'data-export-ready'>; to: string }
  /**
   * That the account's export can be downloaded, with a link to its own page, which carries no
   * token (ADR-0012 §6, clarification).
   */
  | { kind: 'data-export-ready'; to: string; link: string };

/**
 * E-mails to one address: 3 an hour and 12 a day, verification, reset and invitation e-mails
 * counted together (ADR-0017 §5, clarification).
 */
export const emailAllowances = (counterKey: CounterKey, email: string) => [
  { key: counterKey('emails:hour', email), max: 3, window: Temporal.Duration.from({ hours: 1 }) },
  { key: counterKey('emails:day', email), max: 12, window: Temporal.Duration.from({ hours: 24 }) },
];

/** Writes the row of an account e-mail inside `tx`, and queues the job that sends it. */
async function queueEmail(
  tx: Transaction,
  queue: JobQueue,
  row: typeof accountEmails.$inferInsert,
  { send = true } = {},
) {
  const [written] = await tx.insert(accountEmails).values(row).returning({ id: accountEmails.id });
  if (!written) throw new Error('No account e-mail was written.');
  await queueJob(queue, tx, 'account-email', { id: written.id, ...(!send && { send }) });
  return written.id;
}

/** The account e-mails about a change of address, which go to an address of their own. */
type AddressChangeKind = Extract<AccountEmailKind, 'email-change' | 'email-changed'>;

/** Queues an account e-mail to `accountId` inside `tx` (ADR-0014 §7, clarification). */
export function queueAccountEmail(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  kind: Exclude<AccountEmailKind, 'sign-up' | AddressChangeKind>,
) {
  return queueEmail(tx, queue, { kind, accountId });
}

/**
 * Queues an e-mail about `accountId`'s change of address to `email` inside `tx`: the link to the
 * new address, or the notice to the previous one (ADR-0010 §2, ADR-0014 §2). With `send` off, the
 * link is made as any other, and nothing is sent.
 */
export function queueAddressChangeEmail(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  kind: AddressChangeKind,
  email: string,
  options: { send?: boolean } = {},
) {
  return queueEmail(tx, queue, { kind, accountId, email }, options);
}

/**
 * Queues the e-mail with a link to sign up to `email`, which has no account, inside `tx`
 * (ADR-0010 §1, clarification).
 */
export function queueSignUpEmail(tx: Transaction, queue: JobQueue, email: string) {
  return queueEmail(tx, queue, { kind: 'sign-up', email });
}

/**
 * The account e-mail of the row `id`, with a fresh link that replaces any older one for the same
 * purpose (ADR-0014 §7, clarification), or null if there is none to send: the row is gone, sent
 * already or with its account, the address has an account by now, or `send` is off, which only a new
 * address's can be.
 */
export async function prepareAccountEmail(
  context: AccountEmailContext,
  id: string,
  { send = true } = {},
): Promise<AccountEmail | null> {
  const [row] = await context.db
    .select({
      kind: accountEmails.kind,
      address: accountEmails.email,
      accountId: accounts.id,
      to: accounts.email,
    })
    .from(accountEmails)
    .leftJoin(accounts, eq(accounts.id, accountEmails.accountId))
    .where(eq(accountEmails.id, id));
  if (!row) return null;
  const { kind, address, accountId, to } = row;
  if (kind === 'sign-up') return address ? signUpEmail(context, id, address) : null;
  if (!to || !accountId) return null;
  if (kind === 'email-change') {
    return address ? emailChangeEmail(context, { id, accountId, email: address, send }) : null;
  }
  // To the previous address, which the account no longer has (ADR-0014 §2).
  if (kind === 'email-changed') return address ? { kind, to: address } : null;
  if (kind === 'data-export-ready') return { kind, to, link: `${origin(context.auth)}/account` };
  if (kind === 'password-reset') return resetEmail(context, accountId);
  return { kind, to };
}

/**
 * The e-mail with a link to choose a new password, made now, to the address the account has now. The
 * account is held until the link is written, on the library's own connection: a change of address
 * waits for it, and then stops the link with the others (ADR-0028 §1); a change that came first is
 * waited for here, and the link goes to the new address.
 */
function resetEmail(context: AccountEmailContext, accountId: string) {
  return context.db.transaction(async (tx): Promise<AccountEmail | null> => {
    const [account] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .for('share');
    if (!account) return null;
    const link: Link = { purpose: 'password-reset' };
    // It lasts 30 minutes and works once (ADR-0010 §8).
    await linkInTheMaking.run(link, () =>
      context.auth.api.requestPasswordReset({ body: { email: account.email } }),
    );
    if (!link.token) throw new Error('The library made no reset link.');
    return {
      kind: 'password-reset',
      to: account.email,
      link: `${origin(context.auth)}/reset-password/${link.token}`,
    };
  });
}

/** How long a link to sign up works, from when it is sent (ADR-0010 §1, clarification). */
const signUpLinkLifetime = Temporal.Duration.from({ minutes: 30 });

/**
 * The e-mail with a link to sign up as `email`, made now. An address that has an account by now
 * gets none, so its row goes (ADR-0010 §1, clarification).
 */
async function signUpEmail(
  context: AccountEmailContext,
  id: string,
  email: string,
): Promise<AccountEmail | null> {
  const [account] = await context.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.email, email));
  if (account) {
    await forgetAccountEmail(context, id);
    return null;
  }
  const token = randomBytes(32).toString('base64url');
  const internal = await context.auth.$context;
  const expiresAt = Temporal.Now.instant().add(signUpLinkLifetime);
  await linkInTheMaking.run({ purpose: 'sign-up' }, () =>
    internal.internalAdapter.createVerificationValue({
      identifier: signUpLinkId(token),
      value: email,
      expiresAt: new Date(expiresAt.epochMilliseconds),
    }),
  );
  return { kind: 'sign-up', to: email, link: `${origin(context.auth)}/sign-up/${token}` };
}

/** How long a link to confirm a new address works, from when it is sent, as one to sign up. */
const emailChangeLinkLifetime = Temporal.Duration.from({ minutes: 30 });

/**
 * The e-mail to `email` with a link that makes it the address of `accountId`, made now, in place of
 * the account's older links for that (ADR-0014 §7, clarification). For an address that has an account
 * by now, or with `send` off, the link is made all the same and sent to nobody, and the row goes: what
 * the account holds never shows whether an address has one (ADR-0010 §2). The row is held until the
 * link is written, on other connections, so that `forgetEmailChanges` finds either of them.
 */
async function emailChangeEmail(
  context: AccountEmailContext,
  { id, accountId, email, send }: { id: string; accountId: string; email: string; send: boolean },
): Promise<AccountEmail | null> {
  const token = await context.db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.id, id))
      .for('update');
    return held ? newEmailChangeLink(context, accountId, email) : null;
  });
  if (!token) return null;
  const [taken] = await context.db
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.email, email));
  if (taken || !send) {
    await forgetAccountEmail(context, id);
    return null;
  }
  return { kind: 'email-change', to: email, link: `${origin(context.auth)}/change-email/${token}` };
}

/** Which links to confirm a new address are the account's. */
const emailChangeLinksOf = (accountId: string) =>
  and(eq(verifications.purpose, 'email-change'), like(verifications.value, `${accountId} %`));

/** Writes a link that makes `email` the address of `accountId`, in place of its older ones: its token. */
async function newEmailChangeLink(context: AccountEmailContext, accountId: string, email: string) {
  await context.db.delete(verifications).where(emailChangeLinksOf(accountId));
  const token = randomBytes(32).toString('base64url');
  const internal = await context.auth.$context;
  const expiresAt = Temporal.Now.instant().add(emailChangeLinkLifetime);
  await linkInTheMaking.run({ purpose: 'email-change' }, () =>
    internal.internalAdapter.createVerificationValue({
      identifier: emailChangeLinkId(token),
      value: emailChangeLinkValue(accountId, email),
      expiresAt: new Date(expiresAt.epochMilliseconds),
    }),
  );
  return token;
}

/**
 * Drops the account's changes of address under way, inside `tx`: the e-mails not sent yet, then the
 * links. In this order, a link being made for such an e-mail is waited for, and goes too.
 */
export async function forgetEmailChanges(tx: Transaction, accountId: string) {
  await tx
    .delete(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'email-change')));
  await tx.delete(verifications).where(emailChangeLinksOf(accountId));
}

/**
 * Deletes the row `id` once its e-mail is sent, has none to send, or its last try failed: the
 * address it holds is kept no longer (ADR-0014 §7, ADR-0012 §5, clarifications).
 */
export async function forgetAccountEmail(context: AccountEmailContext, id: string) {
  await context.db.delete(accountEmails).where(eq(accountEmails.id, id));
}

/**
 * Deletes every account e-mail older than 3 days, whatever became of its job. Its retries wait at
 * most about 34 hours in all, so only one whose job ended without a last try, or never ran while
 * the worker was down, is that old (ADR-0012 §5, clarification).
 */
export async function deleteOldAccountEmails(context: Pick<SignInContext, 'db' | 'clock'>) {
  const before = context.clock.now().subtract({ hours: 3 * 24 });
  await context.db
    .delete(accountEmails)
    .where(lt(accountEmails.createdAt, new Date(before.epochMilliseconds)));
}

/** The public URL the library was set up with. */
function origin(auth: Auth) {
  const { baseURL } = auth.options;
  if (typeof baseURL !== 'string') throw new Error('The library has no base URL.');
  return baseURL;
}
