import { accounts, verifications, type Database, type Transaction } from '@householdr/db';
import { parseCookies } from 'better-auth/cookies';
import { eq } from 'drizzle-orm';
import type { Auth } from './auth';
import type { Cookie } from './cookies';
import { hashOf } from './links';
import { settledPasswordHash } from './stored-password';

/** Whether the account has two-factor on, so a password alone doesn't sign in to it. */
export async function twoFactorOn(context: { db: Database }, accountId: string) {
  const [account] = await context.db
    .select({ on: accounts.twoFactorEnabled })
    .from(accounts)
    .where(eq(accounts.id, accountId));
  return account?.on ?? false;
}

/**
 * The cookie of the step between a right password and a code, which the library sets and signs:
 * `identifier.signature`, the identifier a random one it keeps, hashed (SEC-7), for 10 minutes.
 */
export const stepCookie = '__Host-householdr.two_factor';

/** The step's cookie among `headers`, as the library signed it; empty if there is none. */
export const stepOf = (headers: Headers) =>
  parseCookies(headers.get('cookie') ?? '').get(stepCookie) ?? '';

/** The identifier in the step's cookie as the library signed it; empty if there is none. */
const identifierOf = (signed: string) => signed.slice(0, Math.max(signed.lastIndexOf('.'), 0));

/** How the library's table knows the password a step was started with: by the step, hashed. */
const stepPasswordId = (identifier: string) => `${identifier}:password`;

/** How long the library keeps a step (ADR-0010 §2). */
const stepLifetime = Temporal.Duration.from({ minutes: 10 });

/**
 * Binds the step among `cookies`, which a right password just started, to that password, by a hash
 * of the hash it is stored as: a code finishes signing in only while it is the account's.
 */
export async function bindStep(context: { auth: Auth }, cookies: Cookie[], passwordHash: string) {
  const identifier = identifierOf(cookies.find(({ name }) => name === stepCookie)?.value ?? '');
  if (!identifier) throw new Error('The library started no step.');
  const internal = await context.auth.$context;
  // As the step itself, by the system's clock, which the library's clean-up goes by.
  const expiresAt = Temporal.Now.instant().add(stepLifetime);
  await internal.internalAdapter.createVerificationValue({
    identifier: stepPasswordId(identifier),
    value: hashOf(passwordHash),
    expiresAt: new Date(expiresAt.epochMilliseconds),
  });
}

/** The condition that finds what binds a step to the password stored as `passwordHash`. */
export const stepBindingsOf = (passwordHash: string) =>
  eq(verifications.value, hashOf(passwordHash));

/**
 * The step the request's cookie carries, if any: its account, and whether that still has the
 * password the step was started with. Only the identifier is looked up, without its signature:
 * guessing one is as hopeless as guessing a session, and the library checks the signature before it
 * accepts a code.
 */
export async function stepIn(context: { auth: Auth; db: Database }, headers: Headers) {
  const identifier = identifierOf(stepOf(headers));
  if (!identifier) return null;
  const internal = await context.auth.$context;
  const step = await internal.internalAdapter.findVerificationValue(identifier);
  const bound = await internal.internalAdapter.findVerificationValue(stepPasswordId(identifier));
  if (!step || !bound) return null;
  const accountId = step.value;
  const passwordKept = async (db: Database | Transaction = context.db) => {
    const hash = await settledPasswordHash({ db }, accountId);
    return hash !== null && hashOf(hash) === bound.value;
  };
  return (await passwordKept()) ? { accountId, passwordKept } : null;
}
