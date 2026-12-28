import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { LinkKind } from '@householdr/db';

/** A link the library makes for an account e-mail: what it is for, and its token once made. */
export interface Link {
  purpose: LinkKind;
  token?: string;
}

/**
 * The link being made in the current call. The library hands a new link's token to a callback of
 * its configuration rather than to whoever asked, so the asker waits for it here.
 */
export const linkInTheMaking = new AsyncLocalStorage<Link>();

/**
 * How the library's table knows a link to sign up by its token: by this, hashed (SEC-7), apart from
 * the reset links it makes itself.
 */
export const signUpLinkId = (token: string) => `sign-up:${token}`;

/** What a token is stored as (SEC-7): the same hash as the library's, which looks links up by it. */
export const hashOf = (token: string) => createHash('sha256').update(token).digest('base64url');

/** How the library's table knows a link to confirm a new e-mail address by its token, hashed. */
export const emailChangeLinkId = (token: string) => `email-change:${token}`;

/**
 * What a link to confirm a new address holds: the account, then the address, apart by a space,
 * which no address has. The account comes first, so a newer request finds the older one to replace.
 */
export const emailChangeLinkValue = (accountId: string, email: string) => `${accountId} ${email}`;

/**
 * The account that signing up with a passkey creates, with the household it creates (ADR-0010 §1,
 * clarification). The library asks a callback of its configuration whom a passkey is for, and
 * hands the verified passkey to another before writing it, so both wait for the account here.
 */
export interface AccountInTheMaking {
  /** The confirmed address of the sign-up link the account is created from. */
  email: string;
  /**
   * Writes the account, with `id`, in the transaction that creates it; false if the address has an
   * account by now. Absent while only the passkey's options are made.
   */
  write?: (id: string) => Promise<boolean>;
}

/**
 * The account in the making in the current call, if any: outside signing up, a passkey is only
 * ever added to the account signed in.
 */
export const accountInTheMaking = new AsyncLocalStorage<AccountInTheMaking>();

/**
 * How the library's table knows, by its token hashed, that an e-mail address came with a recovery
 * code of its account (ADR-0030 §1).
 */
export const codeLinkId = (token: string) => `recovery-code:${token}`;

/** What it holds: the account, and the hash of the code, which it uses up in the end. */
export const codeLinkValue = (accountId: string, hash: string) => `${accountId} ${hash}`;

/** How the library's table knows a link to stop taking an account over by its token (ADR-0043 §2). */
export const stopLinkId = (token: string) => `take-over-stop:${token}`;

/** How the library's table knows a reset link by its token, hashed. */
export const resetLinkId = (token: string) => `reset-password:${token}`;

/**
 * The account that registers a new passkey with a reset link in the current call (ADR-0010 §8), and
 * its address while the passkey's options are made. Without a session, the library asks callbacks
 * of its configuration whom a passkey is for, so they find it here.
 */
export const accountRecovering = new AsyncLocalStorage<{ id: string; email?: string }>();

/**
 * The account whose password the current call reset. The library reports it to a callback of its
 * configuration rather than to whoever asked, so the asker waits for it here.
 */
export const passwordResetInTheMaking = new AsyncLocalStorage<{
  account?: { id: string; email: string };
}>();
