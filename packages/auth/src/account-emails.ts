import { randomBytes } from 'node:crypto';
import {
  guardiansOf,
  householdWarned,
  householdWarning,
  takeOverDay,
  takeOverStarted,
  tellGuardian,
  type Clock,
} from '@householdr/application';
import {
  accountEmails,
  accountGuardians,
  accounts,
  accountSuspended,
  ownAddress,
  queueJob,
  type AccountEmailKind,
  type Database,
  type GuardianEmailKind,
  type JobQueue,
  type LinkKind,
  type Transaction,
  verifications,
} from '@householdr/db';
import { and, eq, inArray, like, lt, notInArray } from 'drizzle-orm';
import { accountWarned, accountWarning } from './account-warning';
import { createAuth, type Auth } from './auth';
import type { CounterKey } from './counter-keys';
import {
  emailChangeLinkId,
  emailChangeLinkValue,
  hashOf,
  linkInTheMaking,
  signUpLinkId,
  stopLinkId,
  type Link,
} from './links';

/** What preparing and finishing an account e-mail needs from the app. */
export interface AccountEmailContext {
  auth: Auth;
  db: Database;
  clock: Clock;
}

/** An account e-mail, ready to be written in the recipient's language and sent. */
export type AccountEmail =
  | SignUpEmail
  /** With the account's culture, such as `nl-BE`, to write it in (ADR-0014 §6). */
  | (EmailToAccount & { culture: string });

/** A link to sign up (ADR-0010 §1, clarification), to someone who has no account, so no culture. */
interface SignUpEmail {
  kind: 'sign-up';
  to: string;
  link: string;
  /** The language its page was in, if it said (ADR-0014 §6). */
  language: string | null;
}

/** One to an account. */
export type EmailToAccount =
  | {
      /**
       * A link to choose a new password (ADR-0010 §8), or to confirm a new address for an account
       * (§1, §2).
       */
      kind: Exclude<LinkKind, 'sign-up'>;
      to: string;
      /** A token link, made now: only its hash is stored (ADR-0014 §7, clarification). */
      link: string;
    }
  /**
   * A notice that a way of signing in changed: the password, which every recovery sends
   * (ADR-0010 §8), a passkey, two-factor or its recovery codes (§2).
   */
  | {
      kind: Exclude<
        AccountEmailKind,
        | LinkKind
        | 'email-changed'
        | 'data-export-ready'
        | 'calendar-address-made'
        | 'access-key-made'
        | 'assistant-connected'
        | 'took-over'
        | TakeOverNews['kind']
        | GuardianEmailKind
        | Warning['kind']
      >;
      to: string;
    }
  /** That the account is the child's own now, with a link to make a way to sign in (ADR-0043 §1). */
  | { kind: 'took-over'; to: string; link: string }
  /**
   * What happened to a child's managed account, to one of its guardians, with a link to the page of
   * their children's devices. It names neither the child nor a household (ADR-0014 §2).
   */
  | { kind: GuardianEmailKind; to: string; link: string }
  /**
   * The same of the e-mail address, to the previous one, with the account's id as the reference to
   * report it with (ADR-0028 §2, clarification).
   */
  | { kind: 'email-changed'; to: string; account: string }
  /**
   * That the account's export can be downloaded, with a link to its own page, which carries no
   * token (ADR-0012 §6, clarification).
   */
  | { kind: 'data-export-ready'; to: string; link: string }
  /** That a calendar address was made, with a link to the page that ends it (ADR-0041 §2). */
  | { kind: 'calendar-address-made'; to: string; link: string }
  | { kind: 'access-key-made' | 'assistant-connected'; to: string; link: string }
  | TakeOverNews
  | Warning;

/** That a child is taking their account over, on `day`, in the account's culture (ADR-0043 §4). */
export type TakeOverNews = { to: string; culture: string; day: string; link: string } & (
  | {
      /** To the new address, with a link that stops it, for whoever reads that address. */
      kind: 'take-over-started';
      /** Whether anyone guards the account, who is told too. */
      guarded: boolean;
    }
  | {
      /** To a guardian, with a link to the page of their children. It names nobody (ADR-0014 §2). */
      kind: 'child-takes-over';
    }
);

/**
 * That nobody used the account, or opened the household, for 24 months, so that it is deleted on a
 * day, with a link to sign in, or to open it, which keeps it (ADR-0012 §5).
 */
export type Warning = {
  to: string;
  account: string;
  /** The account's culture, such as `nl-BE`, for how the day is written. */
  culture: string;
  deletionDay: string;
  keep: string;
} & (
  | {
      kind: 'account-inactive';
      /** Whether it is a child's own, whose profile stays in its households (ADR-0010 §10). */
      child: boolean;
    }
  /**
   * To a guardian, of child's managed account `account`. It names neither the child nor a household
   * (ADR-0033).
   */
  | { kind: 'child-inactive' }
  | { kind: 'household-inactive'; household: string; name: string }
);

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
) {
  const [written] = await tx.insert(accountEmails).values(row).returning({ id: accountEmails.id });
  if (!written) throw new Error('No account e-mail was written.');
  await queueJob(queue, tx, 'account-email', { id: written.id });
  return written.id;
}

/**
 * Queues an account e-mail to `accountId` inside `tx` (ADR-0014 §7, clarification). One about a
 * managed account goes to its guardians (`passToGuardians`).
 */
export function queueAccountEmail(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  kind: Exclude<
    AccountEmailKind,
    | 'sign-up'
    | 'email-change'
    | 'email-changed'
    | 'household-inactive'
    | 'child-inactive'
    | 'child-took-over'
    | 'child-takes-over'
    | ToNewAddress
    | GuardianEmailKind
  >,
) {
  return queueEmail(tx, queue, { kind, accountId });
}

/**
 * Queues the notice that `accountId`'s address changed to `previous`, the one it had, inside `tx`
 * (ADR-0010 §2, ADR-0014 §2).
 */
export function queueEmailChangedEmail(
  tx: Transaction,
  queue: JobQueue,
  accountId: string,
  previous: string,
) {
  return queueEmail(tx, queue, { kind: 'email-changed', accountId, email: previous });
}

/** What only the new address of a child who takes their account over is told. */
type ToNewAddress = Extract<AccountEmailKind, `take-over-${string}`>;

/**
 * Queues what the new address of a child who takes `accountId` over is told, inside `tx`: that it
 * started, is being checked, goes ahead after that, or ended (ADR-0043 §4). The account doesn't have
 * that address yet.
 */
export function queueTakeOverEmail(
  tx: Transaction,
  queue: JobQueue,
  kind: ToNewAddress,
  { accountId, email }: { accountId: string; email: string },
) {
  return queueEmail(tx, queue, { kind, accountId, email });
}

/**
 * Starts a change of `accountId`'s address to `email` inside `tx`, in place of any under way: a link,
 * and with `send` the e-mail to that address. Nobody holds this link's token, which is random and
 * dropped here; as the e-mail goes out, `emailChangeEmail` puts in the token it sends.
 * Without an e-mail the link is the same and works for nobody, so what the account holds never
 * shows whether an address has an account (ADR-0010 §2).
 */
export async function startEmailChange(
  tx: Transaction,
  { queue, clock }: { queue: JobQueue; clock: Clock },
  { accountId, email, send }: { accountId: string; email: string; send: boolean },
) {
  await forgetEmailChanges(tx, accountId);
  const [link] = await tx
    .insert(verifications)
    .values({
      ...freshEmailChangeLink(clock.now()).stored,
      purpose: 'email-change',
      value: emailChangeLinkValue(accountId, email),
    })
    .returning({ id: verifications.id });
  if (!link) throw new Error('No link was written.');
  // The e-mail has its link's id, so sending it only ever writes that one.
  if (send) await queueEmail(tx, queue, { id: link.id, kind: 'email-change', accountId, email });
}

/**
 * Queues the e-mail with a link to sign up to `email`, which has no account, inside `tx`
 * (ADR-0010 §1, clarification), in the `language` its page was in, if it says (ADR-0014 §6).
 */
export function queueSignUpEmail(
  tx: Transaction,
  queue: JobQueue,
  email: string,
  language?: string,
) {
  return queueEmail(tx, queue, { kind: 'sign-up', email, language });
}

/**
 * The account e-mail of the row `id`, with a fresh link that replaces any older one for the same
 * purpose (ADR-0014 §7, clarification), or null if there is none to send: the row is gone, sent
 * already, dropped or with its account, or the address has an account by now.
 */
export async function prepareAccountEmail(
  context: AccountEmailContext,
  id: string,
): Promise<AccountEmail | null> {
  const [row] = await context.db
    .select({
      kind: accountEmails.kind,
      address: accountEmails.email,
      household: accountEmails.householdId,
      child: accountEmails.childId,
      language: accountEmails.language,
      accountId: accounts.id,
      to: ownAddress,
      culture: accounts.culture,
      birthDate: accounts.birthDate,
      suspended: accountSuspended(accounts.id),
    })
    .from(accountEmails)
    .leftJoin(accounts, eq(accounts.id, accountEmails.accountId))
    .where(eq(accountEmails.id, id));
  if (!row) return null;
  const { kind, address, accountId, to, culture, household, child, birthDate } = row;
  if (kind === 'sign-up') {
    return address ? signUpEmail(context, { id, email: address, language: row.language }) : null;
  }
  // Nothing is sent to a suspended account (ADR-0014 §2, clarification).
  if (!accountId || !culture || row.suspended) return null;
  // Also for a managed account, whose child takes it over with that address (ADR-0010 §7).
  if (kind === 'email-change') {
    const change = address && (await emailChangeEmail(context, { id, accountId, email: address }));
    return change ? { ...change, culture } : null;
  }
  if (kind === 'take-over-started') {
    return address ? startedEmail(context, { id, accountId, email: address, culture }) : null;
  }
  if (kind === 'take-over-ended') return address ? { kind, to: address, culture } : null;
  if (kind === 'take-over-checking' || kind === 'take-over-goes-ahead') {
    // Not once it ended.
    const open = await takeOverStarted(context.db, accountId);
    return address && open ? { kind, to: address, culture } : null;
  }
  // Nor to a managed one, which has no address of its own (ADR-0010 §7, clarification).
  if (!to) return null;
  const about = { kind, address, accountId, to, culture, household, child, birthDate };
  const email = await emailToAccount(context, about);
  return email && { ...email, culture };
}

/** What is sent to `accountId`, whose address is `to`, or null if nothing is any more. */
async function emailToAccount(
  context: AccountEmailContext,
  {
    kind,
    address,
    accountId,
    to,
    culture,
    household,
    child,
    birthDate,
  }: {
    kind: Exclude<AccountEmailKind, 'sign-up' | 'email-change' | ToNewAddress>;
    address: string | null;
    accountId: string;
    to: string;
    culture: string;
    household: string | null;
    child: string | null;
    birthDate: string | null;
  },
): Promise<EmailToAccount | null> {
  if (kind === 'account-inactive') {
    const deletionDay = await accountWarning(context, accountId);
    const keep = `${origin(context.auth)}/sign-in`;
    if (!deletionDay) return null;
    const ofChild = birthDate !== null;
    return { kind, to, account: accountId, culture, deletionDay, keep, child: ofChild };
  }
  if (kind === 'child-inactive') {
    // Not to someone who isn't its guardian any more.
    if (!child || !(await guardiansOf(context.db, child)).includes(accountId)) return null;
    const deletionDay = await accountWarning(context, child);
    const keep = `${origin(context.auth)}/children`;
    return deletionDay ? { kind, to, account: child, culture, deletionDay, keep } : null;
  }
  if (kind === 'child-takes-over') {
    // Nor once it ended.
    if (!child || !(await guardiansOf(context.db, child)).includes(accountId)) return null;
    const started = await takeOverStarted(context.db, child);
    const link = `${origin(context.auth)}/children`;
    return started && { kind, to, culture, day: takeOverDay(started), link };
  }
  if (kind === 'household-inactive') {
    const about = household && (await householdWarning(context, { household, account: accountId }));
    if (!about) return null;
    const keep = `${origin(context.auth)}/households/${household}`;
    return { kind, to, account: accountId, culture, household, keep, ...about };
  }
  // To the previous address, which the account no longer has (ADR-0014 §2).
  if (kind === 'email-changed') return address ? { kind, to: address, account: accountId } : null;
  if (kind === 'data-export-ready') return { kind, to, link: `${origin(context.auth)}/account` };
  if (kind === 'calendar-address-made')
    return { kind, to, link: `${origin(context.auth)}/account/calendar` };
  if (kind === 'access-key-made' || kind === 'assistant-connected')
    return { kind, to, link: `${origin(context.auth)}/security` };
  if (kind === 'password-reset' || kind === 'took-over')
    return resetEmail(context, accountId, kind);
  if (isGuardianEmail(kind)) return { kind, to, link: `${origin(context.auth)}/children` };
  return { kind, to };
}

/** What the guardians are e-mailed for each e-mail about a child's managed account. */
const toGuardians: Partial<
  Record<AccountEmailKind, GuardianEmailKind | 'child-removed' | 'child-inactive'>
> = {
  'device-approved': 'child-device-approved',
  'passkey-added': 'child-passkey-added',
  'passkey-removed': 'child-passkey-removed',
  'new-browser': 'child-new-browser',
  'account-unlinked': 'child-unlinked',
  'child-removed': 'child-removed',
  'account-inactive': 'child-inactive',
};

const guardianEmails = new Set<AccountEmailKind>(Object.values(toGuardians));
/** Whether it links to the guardians' page: not that a child was removed, which changes no device. */
const isGuardianEmail = (kind: AccountEmailKind): kind is GuardianEmailKind =>
  kind === 'guardians-asked' ||
  kind === 'guardian-joined' ||
  kind === 'guardian-left' ||
  kind === 'child-take-over-ended' ||
  kind === 'child-take-over-checking' ||
  kind === 'child-take-over-goes-ahead' ||
  (kind !== 'child-removed' && guardianEmails.has(kind));

/**
 * Passes the account e-mail of the row `id` on to the guardians, if it is about a child's managed
 * account, which has no address of its own (ADR-0010 §7, ADR-0014 §2): each guardian gets one of
 * their own, tried again on its own, in place of the child's. It is done as the e-mail goes out, so
 * a change that holds the child's account never waits for a guardian's. What goes to the address the
 * child takes the account over with is the child's, and stays.
 */
export async function passToGuardians(
  { db, queue, clock }: { db: Database; queue: JobQueue; clock: Clock },
  id: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const managed = tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.managed, true));
    const [row] = await tx
      .delete(accountEmails)
      .where(
        and(
          eq(accountEmails.id, id),
          inArray(accountEmails.accountId, managed),
          notInArray(accountEmails.kind, [
            'email-change',
            ...(['take-over-started', 'take-over-ended'] as const),
            ...(['take-over-checking', 'take-over-goes-ahead'] as const),
          ]),
        ),
      )
      .returning({ kind: accountEmails.kind, child: accountEmails.accountId });
    if (!row?.child) return;
    const kind = toGuardians[row.kind];
    const guardians = kind
      ? await tx
          .select({ id: accountGuardians.guardianId })
          .from(accountGuardians)
          .where(eq(accountGuardians.childId, row.child))
          .orderBy(accountGuardians.guardianId)
      : [];
    for (const guardian of guardians) {
      if (kind === 'child-removed') {
        await tellGuardian(tx, { queue, clock }, guardian.id, kind);
        continue;
      }
      // Only the warning needs to know which child it is about, to say when and whether it still is.
      const about = kind === 'child-inactive' ? { childId: row.child } : {};
      if (kind) await queueEmail(tx, queue, { kind, accountId: guardian.id, ...about });
    }
  });
}

/**
 * The e-mail with a link to choose a way to sign in, made now, to the address the account has now. The
 * account is held until the link is written, in the same transaction: a change of address waits for
 * it, and then stops the link with the others (ADR-0028 §1); a change that came first is waited for
 * here, and the link goes to the new address.
 */
function resetEmail(
  context: AccountEmailContext,
  accountId: string,
  kind: 'password-reset' | 'took-over',
) {
  return context.db.transaction(async (tx): Promise<EmailToAccount | null> => {
    const [account] = await tx
      .select({ email: accounts.email })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .for('share');
    if (!account) return null;
    const token = await resetToken(tx, context.auth, account.email);
    return {
      kind,
      to: account.email,
      link: `${origin(context.auth)}/reset-password/${token}`,
    };
  });
}

/**
 * The token of a new reset link for the account with the address `email`, made inside `tx`. It lasts
 * 30 minutes and works once (ADR-0010 §8).
 */
async function resetToken(tx: Transaction, auth: Auth, email: string): Promise<string> {
  const library = createAuth({ db: tx, ...librarySettings(auth), clearExpired: false });
  const link: Link = { purpose: 'password-reset' };
  await linkInTheMaking.run(link, () => library.api.requestPasswordReset({ body: { email } }));
  if (!link.token) throw new Error('The library made no reset link.');
  return link.token;
}

/** How long a link to sign up works, from when it is sent (ADR-0010 §1, clarification). */
const signUpLinkLifetime = Temporal.Duration.from({ minutes: 30 });

/**
 * The e-mail with a link to sign up as `email`, made now. An address that has an account by now
 * gets none, so its row goes (ADR-0010 §1, clarification).
 */
async function signUpEmail(
  context: AccountEmailContext,
  { id, email, language }: { id: string; email: string; language: string | null },
): Promise<SignUpEmail | null> {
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
  const link = `${origin(context.auth)}/sign-up/${token}`;
  return { kind: 'sign-up', to: email, link, language };
}

/** How long a link to confirm a new address works, from when it is sent, as one to sign up. */
const emailChangeLinkLifetime = Temporal.Duration.from({ minutes: 30 });

/** A new token for a link to confirm a new address made at `now`, and what is stored of it. */
function freshEmailChangeLink(now: Temporal.Instant) {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    stored: {
      identifier: hashOf(emailChangeLinkId(token)),
      expiresAt: new Date(now.add(emailChangeLinkLifetime).epochMilliseconds),
    },
  };
}

/**
 * The e-mail `id` to `email` with a link that makes it the address of `accountId`: the link of the
 * request it is sent for, with a token made now, from when it works (ADR-0014 §7, clarification).
 * That link may be gone, since the library clears those that expired and an e-mail is tried for
 * longer than one works (ADR-0012 §5, clarification), so it is the e-mail's row that says the request
 * stands: it is held until the link is written, and without it nothing goes out. An address that has
 * an account by now gets nothing, and the row goes (ADR-0010 §2).
 */
function emailChangeEmail(
  context: AccountEmailContext,
  { id, accountId, email }: { id: string; accountId: string; email: string },
): Promise<EmailToAccount | null> {
  return context.db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.id, id))
      .for('update');
    if (!held) return null;
    const [taken] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.email, email));
    if (taken) {
      await tx.delete(accountEmails).where(eq(accountEmails.id, id));
      return null;
    }
    const { token, stored } = freshEmailChangeLink(Temporal.Now.instant());
    await tx
      .insert(verifications)
      .values({
        id,
        ...stored,
        purpose: 'email-change',
        value: emailChangeLinkValue(accountId, email),
      })
      .onConflictDoUpdate({ target: verifications.id, set: stored });
    const link = `${origin(context.auth)}/change-email/${token}`;
    return { kind: 'email-change', to: email, link } as const;
  });
}

/**
 * How long a link to stop taking an account over is kept at most: longer than that can take, as it
 * goes with it (ADR-0043 §2).
 */
const stopLinkLifetime = Temporal.Duration.from({ hours: 30 * 24 });

/**
 * The e-mail `id` that tells `email` that it becomes the address of `accountId`, and when, with a link
 * made now that stops it (ADR-0043 §2, §4), or null once that ended. Its row is held until the link is
 * written: ending it drops the row first (`forgetStopLinks`), so no link outlives it.
 */
function startedEmail(
  context: AccountEmailContext,
  {
    id,
    accountId,
    email,
    culture,
  }: { id: string; accountId: string; email: string; culture: string },
): Promise<(TakeOverNews & { kind: 'take-over-started' }) | null> {
  return context.db.transaction(async (tx) => {
    const [held] = await tx
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(eq(accountEmails.id, id))
      .for('update');
    const started = held && (await takeOverStarted(tx, accountId));
    if (!started) return null;
    const token = randomBytes(32).toString('base64url');
    const expiresAt = Temporal.Now.instant().add(stopLinkLifetime);
    const stored = {
      identifier: hashOf(stopLinkId(token)),
      expiresAt: new Date(expiresAt.epochMilliseconds),
    };
    await tx
      .insert(verifications)
      .values({ id, ...stored, purpose: 'take-over-stop', value: accountId })
      .onConflictDoUpdate({ target: verifications.id, set: stored });
    return {
      ...{ kind: 'take-over-started', to: email, culture, day: takeOverDay(started) },
      guarded: (await guardiansOf(tx, accountId)).length > 0,
      link: `${origin(context.auth)}/stop-take-over/${token}`,
    } as const;
  });
}

/** The e-mail that taking `accountId` over started, not sent yet, whose link stops it. */
const startedEmailOf = (accountId: string) =>
  and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'take-over-started'));

/** Holds that e-mail until `tx` ends, as ending it takes it before the link (`holds.ts`). */
export async function holdStartedEmail(tx: Transaction, accountId: string) {
  await tx
    .select({ id: accountEmails.id })
    .from(accountEmails)
    .where(startedEmailOf(accountId))
    .for('update');
}

/** Drops the link to stop taking `accountId` over, and before it the e-mail it would go out with. */
export async function forgetStopLinks(tx: Transaction, accountId: string) {
  await tx.delete(accountEmails).where(startedEmailOf(accountId));
  await tx
    .delete(verifications)
    .where(and(eq(verifications.purpose, 'take-over-stop'), eq(verifications.value, accountId)));
}

/** That it is being checked, or goes ahead: what is no longer so once it ended. */
export const checkEmails = ['take-over-checking', 'take-over-goes-ahead'] as const;
/** What is written about a take-over while the account is held, and has no link that stops it. */
const heldEmails = [...checkEmails, 'take-over-ended', 'took-over'] as const;

/**
 * Drops the account's e-mails not sent yet, before the account is held (`holds.ts`), except those that
 * are written while it is. Someone else could write one of those after this passed: whoever then dropped
 * it before holding the account would keep out who holds that and comes for it (`forgetHeldEmails`).
 */
export async function forgetUnsentEmails(tx: Transaction, accountId: string) {
  await tx
    .delete(accountEmails)
    .where(
      and(eq(accountEmails.accountId, accountId), notInArray(accountEmails.kind, [...heldEmails])),
    );
}

/** Drops those that are written while the account is held, by who holds it. */
export async function forgetHeldEmails(
  tx: Transaction,
  accountId: string,
  kinds: readonly (typeof heldEmails)[number][] = heldEmails,
) {
  await tx
    .delete(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), inArray(accountEmails.kind, kinds)));
}

/** Which links to confirm a new address are the account's. */
const emailChangeLinksOf = (accountId: string) =>
  and(eq(verifications.purpose, 'email-change'), like(verifications.value, `${accountId} %`));

/**
 * Drops the account's changes of address under way, inside `tx`: the e-mails not sent yet, then the
 * links, whose ids it gives. Whoever needs both takes them in this order, so one being sent is waited
 * for, and its link goes too.
 */
export async function forgetEmailChanges(tx: Transaction, accountId: string): Promise<string[]> {
  await tx
    .delete(accountEmails)
    .where(and(eq(accountEmails.accountId, accountId), eq(accountEmails.kind, 'email-change')));
  const links = await tx
    .delete(verifications)
    .where(emailChangeLinksOf(accountId))
    .returning({ id: verifications.id });
  return links.map(({ id }) => id);
}

/**
 * Deletes the row `id` once its e-mail is sent, has none to send, or its last try failed: the
 * address it holds is kept no longer (ADR-0014 §7, ADR-0012 §5, clarifications).
 */
export async function forgetAccountEmail(context: AccountEmailContext, id: string) {
  await context.db.delete(accountEmails).where(eq(accountEmails.id, id));
}

/**
 * Deletes the row `id` as `email` was sent, and keeps what it told of a deletion, which only then can
 * go ahead (ADR-0012 §5, clarification). When keeping it fails, the row stays, and the e-mail is sent
 * again.
 */
export async function accountEmailSent(
  context: AccountEmailContext,
  id: string,
  email: AccountEmail,
) {
  if (email.kind === 'account-inactive' || email.kind === 'child-inactive') {
    await accountWarned(context, email.account, email.deletionDay);
  } else if (email.kind === 'household-inactive') {
    await householdWarned(context, email, email.deletionDay);
  }
  await forgetAccountEmail(context, id);
}

/**
 * Deletes every account e-mail older than 3 days, whatever became of its job. Its retries wait at
 * most about 34 hours in all, so only one whose job ended without a last try, or never ran while
 * the worker was down, is that old (ADR-0012 §5, clarification).
 */
export async function deleteOldAccountEmails(context: { db: Database; clock: Clock }) {
  const before = context.clock.now().subtract({ hours: 3 * 24 });
  await context.db
    .delete(accountEmails)
    .where(lt(accountEmails.createdAt, new Date(before.epochMilliseconds)));
}

/** What the library was set up with, to set it up the same over a transaction. */
export function librarySettings(auth: Auth) {
  const { secret } = auth.options;
  if (!secret) throw new Error('The library has no secret.');
  return { baseUrl: origin(auth), secret };
}

/** The public URL the library was set up with. */
export function origin(auth: Auth) {
  const { baseURL } = auth.options;
  if (typeof baseURL !== 'string') throw new Error('The library has no base URL.');
  return baseURL;
}
