import { passkey } from '@better-auth/passkey';
import {
  accounts,
  credentials,
  passkeys,
  sessions,
  twoFactors,
  verifications,
  type Database,
  type Transaction,
} from '@householdr/db';
import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { deviceOf } from './device';
import { libraryLog } from './library-log';
import {
  accountInTheMaking,
  accountRecovering,
  linkInTheMaking,
  passwordResetInTheMaking,
} from './links';
import { hashPassword, verifyPassword } from './slow-hash';
import type { TotpKeys } from './totp-keys';

export interface AuthSettings {
  /** The database, or a transaction that everything the library writes joins. */
  db: Database | Transaction;
  /**
   * Whether looking up a link or code also deletes every one that expired, as the library does now
   * and then. Off in a transaction that holds an account: another change of it may hold one of those
   * and wait for the account.
   */
  clearExpired?: boolean;
  /** The public URL people reach the app at, such as `https://householdr.example.org`. */
  baseUrl: string;
  /** Signs session cookies: at least 32 random bytes. */
  secret: string;
  /**
   * The keys that encrypt the secrets of authenticator apps (ADR-0017 §7).
   * Absent where nothing reads or writes those, such as in the worker: the library then can't.
   */
  totpKeys?: TotpKeys;
}

/** After how long without use a session ends (ADR-0010 §6). */
export const unusedSessionEnds = Temporal.Duration.from({ hours: 30 * 24 });

/** The same for a child's managed account, as signing in again needs a guardian (ADR-0010 §6). */
export const managedUnusedSessionEnds = Temporal.Duration.from({ hours: 90 * 24 });

/**
 * When a session started at `createdAt` ends, however much it is used: a year later (ADR-0037 §2).
 * Signing in starts one, and so does confirming it's you.
 */
export const sessionYearEnds = (createdAt: Date) =>
  Temporal.Instant.fromEpochMilliseconds(createdAt.getTime()).add({ hours: 365 * 24 });

/**
 * How recent a sign-in must be for what asks for one, such as removing a member. An older one
 * confirms it is still the same person by signing in again (ADR-0010 §6). Changing how the account
 * signs in asks for a factor instead (ADR-0028 §3).
 */
export const recentSignIn = Temporal.Duration.from({ minutes: 10 });

/**
 * Has the library encrypt with the versioned TOTP keys rather than with the session secret, which it
 * would use otherwise (ADR-0012 §4, ADR-0017 §7): a key can then be rotated without locking anyone
 * out of their second factor or signing anyone out. Of the library's features this app uses, only
 * the two-factor plugin encrypts anything.
 */
function totpEncryption(keys: TotpKeys | undefined) {
  return {
    id: 'totp-encryption',
    init: () => ({
      context: {
        secretConfig: {
          keys: new Map(keys?.keys),
          // Without keys, no version is current, so encrypting fails rather than falling back.
          currentVersion: keys?.current ?? -1,
          legacySecret: undefined,
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}

/** Starts a session for an account, which says whether its device was `approved` (ADR-0010 §4). */
const startSession = (approved: boolean) =>
  createAuthEndpoint.serverOnly(
    { method: 'POST', body: v.object({ accountId: v.string() }) },
    async (ctx) => {
      const { internalAdapter } = ctx.context;
      const user = await internalAdapter.findUserById(ctx.body.accountId);
      if (!user) throw new Error('No such account.');
      const session = await internalAdapter.createSession(user.id, false, { approved });
      await setSessionCookie(ctx, { session, user });
    },
  );

/**
 * Sessions the app starts itself, with the library's own cookie, once it has checked that it may:
 * for an account whose holder approved this device from another one (ADR-0010 §4), and for one just
 * created with a password (§1). Only `collectSession` and `createAccountWithPassword` call them: the
 * library serves no route for either.
 */
const ownSessions = {
  id: 'own-sessions',
  endpoints: {
    startApprovedSession: startSession(true),
    startFirstSession: startSession(false),
  },
} satisfies BetterAuthPlugin;

/**
 * The authentication library over the `auth` tables (ADR-0008 §9 and ADR-0023 §2,
 * clarifications). Sign-in methods are added by the features that offer them (ADR-0010 §2).
 */
export function createAuth({ db, baseUrl, secret, totpKeys, clearExpired = true }: AuthSettings) {
  return betterAuth({
    appName: 'Householdr',
    baseURL: baseUrl,
    secret,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: accounts,
        account: credentials,
        session: sessions,
        verification: verifications,
        passkey: passkeys,
        twoFactor: twoFactors,
      },
    }),
    emailAndPassword: {
      enabled: true,
      // At least 12 characters, and no rules about what they are (ADR-0010 §2).
      minPasswordLength: 12,
      password: { hash: hashPassword, verify: verifyPassword },
      // Accounts are made from a confirmed address; one that isn't confirmed can't sign in.
      requireEmailVerification: true,
      // A reset link lasts 30 minutes (ADR-0010 §8). The worker sends it, so the library only
      // hands its token over (ADR-0014 §7, clarification).
      resetPasswordTokenExpiresIn: 30 * 60,
      sendResetPassword: ({ token }) => {
        const link = linkInTheMaking.getStore();
        if (link) link.token = token;
        return Promise.resolve();
      },
      // Every recovery ends all sessions (ADR-0010 §8).
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: ({ user }) => {
        const reset = passwordResetInTheMaking.getStore();
        if (reset) reset.account = { id: user.id, email: user.email };
        return Promise.resolve();
      },
    },
    user: {
      // Every account has a culture (ADR-0008 §6), also those the library makes.
      additionalFields: {
        culture: { type: 'string', required: true, input: false },
        // Whether it is a child's managed account, whose sessions last longer (ADR-0010 §6).
        managed: { type: 'boolean', required: false, input: false },
      },
    },
    session: {
      // A session lasts 30 days (ADR-0010 §6). `currentSession` extends one in use, as the library
      // knows no end to that (ADR-0037 §2).
      expiresIn: unusedSessionEnds.total('seconds'),
      disableSessionRefresh: true,
      freshAge: recentSignIn.total('seconds'),
      // The device it was started on, for the security page (ADR-0010 §6).
      additionalFields: {
        browser: { type: 'string', required: false, input: false },
        system: { type: 'string', required: false, input: false },
        // Whether another device approved it (ADR-0010 §4).
        approved: { type: 'boolean', required: false, input: false },
        // Whether its browser keeps the person's own tasks (ADR-0050 §1).
        keepsTasks: { type: 'boolean', required: false, input: false },
      },
    },
    advanced: {
      // Random UUID keys, like every other table (CODE-17).
      database: { generateId: 'uuid' },
      ipAddress: { disableIpTracking: true },
      // `__Host-` cookies (ADR-0017 §4). The library's own secure setting would name them
      // `__Secure-`, so the prefix and attributes are set here instead.
      useSecureCookies: false,
      cookiePrefix: '__Host-householdr',
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: 'lax', path: '/' },
    },
    databaseHooks: {
      // A link made for an account e-mail replaces the older ones for the same purpose and account
      // (ADR-0014 §7, clarification), and is marked with its purpose to be found the next time.
      verification: {
        create: {
          before: async (verification) => {
            const link = linkInTheMaking.getStore();
            if (!link) return;
            await db
              .delete(verifications)
              .where(
                and(
                  eq(verifications.purpose, link.purpose),
                  eq(verifications.value, verification.value),
                ),
              );
            return { data: { ...verification, purpose: link.purpose } };
          },
        },
      },
      // Without tracking the library still writes an empty address; a session keeps none, and of
      // the user agent only the browser's and system's names. The database refuses the rest
      // (ADR-0012 §2, clarification). A session the library makes in place of another, such as
      // when two-factor is turned on, has no user agent of its own and keeps the names it took over.
      session: {
        create: {
          before: (session) =>
            Promise.resolve({
              data: {
                ...session,
                ...(session.userAgent ? deviceOf(session.userAgent) : {}),
                ipAddress: null,
                userAgent: null,
                // One in the place of another keeps the date that one was started (ADR-0037 §2).
                expiresAt: new Date(
                  Math.min(
                    session.expiresAt.getTime(),
                    sessionYearEnds(session.createdAt).epochMilliseconds,
                  ),
                ),
              },
            }),
        },
      },
    },
    // Tokens and codes are looked up by their hash, never stored as they are (SEC-7).
    verification: {
      storeIdentifier: 'hashed',
      disableCleanup: !clearExpired,
      additionalFields: { purpose: { type: 'string', required: false, input: false } },
    },
    plugins: [
      // Passkeys for this site only, checked against its own address rather than the one a request
      // says it comes from (ADR-0010 §2).
      passkey({
        rpID: new URL(baseUrl).hostname,
        rpName: 'Householdr',
        origin: new URL(baseUrl).origin,
        // A passkey is two factors because the device also checks who holds it, with a fingerprint,
        // a face, a PIN or its screen lock (ADR-0010 §2, clarification). The library asks browsers
        // for that, and refuses every new passkey and every answer that says it wasn't done.
        authenticatorSelection: { userVerification: 'required' },
        // Signing up makes the account's first passkey before the account exists (ADR-0010 §1, §3,
        // clarification), and a reset link registers one without a session (§8). Anywhere else a
        // passkey needs the session of its account, which `passkeys.ts` checks has confirmed adding
        // it with a factor (ADR-0028 §3).
        registration: {
          requireSession: false,
          resolveUser: () => {
            const recovering = accountRecovering.getStore();
            if (recovering?.email) {
              return { id: recovering.id, name: recovering.email, displayName: recovering.email };
            }
            const account = accountInTheMaking.getStore();
            if (!account) throw new APIError('UNAUTHORIZED');
            // The account's id, chosen now, and its address, which password managers show.
            return { id: crypto.randomUUID(), name: account.email, displayName: account.email };
          },
          afterVerification: async ({ ctx, user }) => {
            const recovering = accountRecovering.getStore();
            if (recovering) {
              if (user.id !== recovering.id) throw new APIError('BAD_REQUEST');
              return;
            }
            const account = accountInTheMaking.getStore();
            if (!account) {
              const session = await getSessionFromCtx(ctx);
              if (session?.user.id !== user.id) throw new APIError('UNAUTHORIZED');
              return;
            }
            // Made for this address, and written before the passkey and the session that need it.
            if (user.name !== account.email || !account.write || !(await account.write(user.id))) {
              throw new APIError('BAD_REQUEST');
            }
          },
        },
      }),
      // Codes from an authenticator app after the password (ADR-0010 §2); recovery codes are the
      // app's own (ADR-0030 §1). A password sign-in of an account that has them on leaves no
      // session, only a step that waits for a code for 10 minutes; a passkey sign-in never asks for
      // one.
      twoFactor({
        issuer: 'Householdr',
        twoFactorCookieMaxAge: 10 * 60,
        // Wrong codes make the next attempt wait instead, counted per account (ADR-0010 §2,
        // clarification): the library's lock-out would let anyone who knows the password lock
        // the person whose account it is out.
        accountLockout: { enabled: false },
      }),
      totpEncryption(totpKeys),
      ownSessions,
    ],
    // Nothing leaves the server, on our hosting or a self-hosted one (SEC-13).
    telemetry: { enabled: false },
    logger: libraryLog,
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** The library as `auth` is set up, with everything it reads and writes inside `tx`. */
export async function authWithin(auth: Auth, tx: Transaction) {
  const { baseURL, secret } = auth.options;
  const { secretConfig } = await auth.$context;
  if (typeof baseURL !== 'string' || !secret || typeof secretConfig === 'string') {
    throw new Error('The library has no base URL, secret or TOTP keys.');
  }
  const totpKeys = { current: secretConfig.currentVersion, keys: secretConfig.keys };
  return createAuth({ db: tx, baseUrl: baseURL, secret, totpKeys, clearExpired: false });
}
