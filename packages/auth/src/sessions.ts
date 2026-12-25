import type { Clock } from '@householdr/application';
import {
  accounts,
  accountSuspended,
  deviceRequests,
  pushSubscriptions,
  sessions,
  type Database,
  type Transaction,
} from '@householdr/db';
import { and, eq, gt, isNull, lte, ne, or } from 'drizzle-orm';
import * as v from 'valibot';
import { forManagedSessions, type Auth } from './auth';
import { cookieHeader, cookiesFrom, type Cookie } from './cookies';
import { holdAccount } from './holds';

/** The session's cookie (ADR-0017 §4): a request without it has no session to look up. */
export const sessionCookie = '__Host-householdr.session_token';

/** Who a request is signed in as, and in which session. */
export interface Session {
  id: string;
  accountId: string;
  /** The account's culture, such as `nl-BE`: how values are written for it (ADR-0008 §6). */
  culture: string;
  /** Whether its guardians manage the account, as a child's (ADR-0010 §7). */
  managed: boolean;
  /** Whether another device approved it (ADR-0010 §4): a managed account's, by a guardian (§7). */
  approved: boolean;
}

/**
 * The session the request's cookies belong to, if it is still valid, and the cookies to set with
 * the response: a session in use is extended once a day, and one that ended is cleared
 * (ADR-0010 §6). The account's culture comes with the account the library looks up anyway. A managed
 * account's session is then extended to 90 days, and the later cookie is the one that counts.
 */
export async function currentSession(
  auth: Auth,
  headers: Headers,
): Promise<{ session: Session | null; cookies: Cookie[] }> {
  const { headers: set, response } = await auth.api.getSession({ headers, returnHeaders: true });
  const longer = response?.user.managed
    ? await forManagedSessions(auth).api.getSession({ headers, returnHeaders: true })
    : null;
  return {
    session: response && {
      id: response.session.id,
      accountId: response.user.id,
      culture: response.user.culture,
      managed: response.user.managed === true,
      approved: response.session.approved === true,
    },
    cookies: [...cookiesFrom(set), ...(longer ? cookiesFrom(longer.headers) : [])],
  };
}

/** What the security page's changes need. */
export interface SessionsContext {
  db: Database;
  clock: Clock;
}

/**
 * Whether `session` can still be used: not signed out, here or from another device, not expired, and
 * its account not suspended (ADR-0010 §6, ADR-0018 §8). For a response that stays open longer than
 * the check it began with (ADR-0019 §1). It never extends the session, as a request does.
 */
export async function sessionStands(
  { db, clock }: { db: Database | Transaction; clock: Clock },
  session: Session,
): Promise<boolean> {
  const [row] = await db
    .select({ suspended: accountSuspended(sessions.userId) })
    .from(sessions)
    .where(
      and(
        eq(sessions.id, session.id),
        gt(sessions.expiresAt, new Date(clock.now().epochMilliseconds)),
      ),
    );
  return row !== undefined && !row.suspended;
}

/** A signed-in device of the account, as the security page lists it (ADR-0010 §6). */
export interface Device {
  id: string;
  browser: string | null;
  system: string | null;
  lastUsed: Temporal.Instant;
  /** The device this request comes from. */
  current: boolean;
}

/** Every device the account is signed in on: this one first, then the most recently used. */
export async function signedInDevices(
  context: SessionsContext,
  session: Session,
): Promise<Device[]> {
  const rows = await context.db
    .select({
      id: sessions.id,
      browser: sessions.browser,
      system: sessions.system,
      updatedAt: sessions.updatedAt,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.userId, session.accountId),
        gt(sessions.expiresAt, new Date(context.clock.now().epochMilliseconds)),
      ),
    );
  return rows
    .map(({ updatedAt, ...row }) => ({
      ...row,
      lastUsed: Temporal.Instant.fromEpochMilliseconds(updatedAt.getTime()),
      current: row.id === session.id,
    }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) || Temporal.Instant.compare(b.lastUsed, a.lastUsed),
    );
}

/** What the form to sign a device out sends (CODE-12). */
export const deviceToSignOut = v.object({ session: v.pipe(v.string(), v.uuid()) });

export type SignOutDeviceResult =
  | { ok: true }
  /** Not a session of this account, or one that has already ended. */
  | { ok: false; error: 'not-found' };

/** Signs one of the account's devices out (ADR-0010 §6, ADR-0018 §2). */
export async function signOutDevice(
  context: SessionsContext,
  session: Session,
  input: unknown,
): Promise<SignOutDeviceResult> {
  const parsed = v.safeParse(deviceToSignOut, input);
  if (!parsed.success) return { ok: false, error: 'not-found' };
  const ended = await context.db
    .delete(sessions)
    .where(and(eq(sessions.id, parsed.output.session), eq(sessions.userId, session.accountId)))
    .returning({ id: sessions.id });
  return ended.length > 0 ? { ok: true } : { ok: false, error: 'not-found' };
}

/**
 * Signs every device of the account out except this one (ADR-0010 §6). An approval that a device
 * hasn't collected yet lapses with them (§4, clarification), also one this device gave for a child:
 * the account is held, so none of its own is collected meanwhile.
 */
export async function signOutOtherDevices(context: SessionsContext, session: Session) {
  await context.db.transaction(async (tx) => {
    await holdAccount(tx, session.accountId);
    await tx
      .delete(deviceRequests)
      .where(
        and(
          or(
            eq(deviceRequests.accountId, session.accountId),
            eq(deviceRequests.approvedBySession, session.id),
          ),
          isNull(deviceRequests.usedAt),
        ),
      );
    await tx
      .delete(sessions)
      .where(and(eq(sessions.userId, session.accountId), ne(sessions.id, session.id)));
  });
}

/**
 * Starts putting another session in the place of `old`, in the browser that has it: the result does
 * so, given the new one. For the same account, push stays on on this device (ADR-0014 §7,
 * clarification); for another, it ends with the old session. An approval that a new device hasn't
 * collected yet ends with it either way (ADR-0010 §4). In two steps, since the library may end the
 * old session as it starts the new one. The account is held first, in the order of `holds.ts`, so
 * whatever ends all its sessions meanwhile, such as a reset, comes before or after.
 */
export async function replacing(tx: Transaction, old: Pick<Session, 'id' | 'accountId'>) {
  await tx
    .select({ id: accounts.id })
    .from(accounts)
    .where(eq(accounts.id, old.accountId))
    .for('key share');
  const pushes = await tx
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.sessionId, old.id));
  return async (started: Session | null) => {
    await tx.delete(sessions).where(eq(sessions.id, old.id));
    if (!started || pushes.length === 0) return;
    const [stands] = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, started.id), eq(sessions.userId, old.accountId)))
      .for('key share');
    if (!stands) return;
    await tx
      .insert(pushSubscriptions)
      .values(pushes.map((push) => ({ ...push, sessionId: started.id })));
  };
}

/** Puts the session that `cookies` start in the place of `old`, in the browser that has it. */
export async function replaceSession(
  { auth, db }: { auth: Auth; db: Database },
  old: Pick<Session, 'id' | 'accountId'>,
  cookies: Cookie[],
) {
  const { session } = await currentSession(auth, new Headers({ cookie: cookieHeader(cookies) }));
  await db.transaction(async (tx) => (await replacing(tx, old))(session));
}

/** Signs this device out, and returns the cookie that clears its session. */
export async function signOut(context: SessionsContext, session: Session): Promise<Cookie[]> {
  await context.db.delete(sessions).where(eq(sessions.id, session.id));
  return [
    {
      name: sessionCookie,
      value: '',
      options: { path: '/', maxAge: 0, secure: true, httpOnly: true, sameSite: 'lax' },
    },
  ];
}

/**
 * Deletes the sessions that expired, and returns how many (ADR-0012 §5, clarification): nobody can use
 * one any more. The push subscriptions made in one go with it, as when it is signed out. One extended
 * meanwhile stays. Runs twice harmlessly.
 */
export async function deleteExpiredSessions({ db, clock }: SessionsContext): Promise<number> {
  const { rowCount } = await db
    .delete(sessions)
    .where(lte(sessions.expiresAt, new Date(clock.now().epochMilliseconds)));
  return rowCount ?? 0;
}
