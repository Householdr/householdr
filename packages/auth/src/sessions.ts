import type { Clock } from '@householdr/application';
import {
  accounts,
  accountSuspended,
  accessKeys,
  calendarAddresses,
  deviceRequests,
  pushSubscriptions,
  sessions,
  type Database,
  type Transaction,
} from '@householdr/db';
import { parseCookies } from 'better-auth/cookies';
import { and, eq, gt, isNull, lte, ne, or } from 'drizzle-orm';
import * as v from 'valibot';
import { managedUnusedSessionEnds, sessionYearEnds, unusedSessionEnds, type Auth } from './auth';
import { cookieHeader, cookiesFrom, type Cookie } from './cookies';
import { holdAccount } from './holds';

/** The session's cookie (ADR-0017 §4): a request without it has no session to look up. */
export const sessionCookie = '__Host-householdr.session_token';

/** How the session's cookie is set, as the library sets it on signing in (`auth.ts`). */
const cookieOptions = { path: '/', secure: true, httpOnly: true, sameSite: 'lax' } as const;

/** Who a request is signed in as, and in which session. */
export interface Session {
  id: string;
  accountId: string;
  /** The account's name, for its avatar (ADR-0048 §2). */
  name: string;
  /** The account's culture, such as `nl-BE`: how values are written for it (ADR-0008 §6). */
  culture: string;
  /** Whether its guardians manage the account, as a child's (ADR-0010 §7). */
  managed: boolean;
  /** Whether another device approved it (ADR-0010 §4): a managed account's, by a guardian (§7). */
  approved: boolean;
  /** Whether its browser keeps a copy of their own tasks, as they chose (ADR-0050 §1). */
  keepsTasks: boolean;
}

const day = Temporal.Duration.from({ hours: 24 });

/**
 * When a session used `now` ends: 30 days later, or 90 for a managed account's, as signing a child in
 * again needs a guardian (ADR-0010 §6), and at most a year after it was started (ADR-0037 §2). Null
 * while that needs no writing: it was used in the last day.
 */
function extendedTo(
  { createdAt, updatedAt, expiresAt }: { createdAt: Date; updatedAt: Date; expiresAt: Date },
  managed: boolean,
  now: Temporal.Instant,
): Temporal.Instant | null {
  const instant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime());
  const unused = now.add(managed ? managedUnusedSessionEnds : unusedSessionEnds);
  const last = sessionYearEnds(createdAt);
  const ends = Temporal.Instant.compare(unused, last) < 0 ? unused : last;
  const dayLater = (from: Date, to: Temporal.Instant) =>
    Temporal.Instant.compare(instant(from).add(day), to) <= 0;
  // The day it was last used is kept too, also once it can't last any longer.
  return dayLater(expiresAt, ends) || dayLater(updatedAt, now) ? ends : null;
}

/**
 * The session the request's cookies belong to, if it is still valid, and the cookies to set with
 * the response: a session in use is extended once a day (`extendedTo`), with a cookie that lasts as
 * long, and one that ended is cleared (ADR-0010 §6). The account's name and culture come with the
 * account the library looks up anyway.
 */
export async function currentSession(
  auth: Auth,
  headers: Headers,
): Promise<{ session: Session | null; cookies: Cookie[] }> {
  const { headers: set, response } = await auth.api.getSession({ headers, returnHeaders: true });
  const cookies = cookiesFrom(set);
  if (!response) return { session: null, cookies };
  // The library dates and ends sessions by the real time, so this does too.
  const now = Temporal.Now.instant();
  const managed = response.user.managed === true;
  const ends = extendedTo(response.session, managed, now);
  if (ends) {
    const { internalAdapter } = await auth.$context;
    const extended = await internalAdapter.updateSession(response.session.token, {
      expiresAt: new Date(ends.epochMilliseconds),
      updatedAt: new Date(now.epochMilliseconds),
    });
    // Signed out in the meantime.
    if (!extended) return { session: null, cookies };
    const value = parseCookies(headers.get('cookie') ?? '').get(sessionCookie) ?? '';
    const maxAge = Math.floor(ends.since(now).total('seconds'));
    cookies.push({ name: sessionCookie, value, options: { ...cookieOptions, maxAge } });
  }
  return {
    session: {
      id: response.session.id,
      accountId: response.user.id,
      name: response.user.name,
      culture: response.user.culture,
      managed,
      approved: response.session.approved === true,
      keepsTasks: response.session.keepsTasks === true,
    },
    cookies,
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
    await endOtherSessions(tx, session);
  });
}

/**
 * The same within the change `tx`, which holds the account already: turning two-factor on does it too,
 * so that two factors count for every session (ADR-0037 §1, clarification). The devices of children
 * the account guards stay signed in.
 */
export async function endOtherSessions(tx: Transaction, session: Session) {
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
  await endSessions(tx, session.accountId, { except: session.id });
}

/**
 * Ends every session of the account within the change `tx`, but `except` if given, and what works
 * without one: the address of its calendar (ADR-0041 §2) and its access keys (ADR-0025 §2). Whatever
 * signs an account out everywhere, or everywhere else, does it here, so none of it leaves those
 * working. Returns the sessions ended.
 */
export async function endSessions(
  tx: Transaction,
  accountId: string,
  { except }: { except?: string } = {},
): Promise<string[]> {
  await tx.delete(calendarAddresses).where(eq(calendarAddresses.accountId, accountId));
  await tx.delete(accessKeys).where(eq(accessKeys.accountId, accountId));
  const ended = await tx
    .delete(sessions)
    .where(
      and(
        eq(sessions.userId, accountId),
        except === undefined ? undefined : ne(sessions.id, except),
      ),
    )
    .returning({ id: sessions.id });
  return ended.map(({ id }) => id);
}

/**
 * Starts putting another session in the place of `old`, in the browser that has it: the result does
 * so, given the new one. For the same account, push stays on on this device (ADR-0014 §7,
 * clarification), and so does keeping their tasks there (ADR-0050 §1); for another, both end with the
 * old session. An approval that a new device hasn't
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
  const [kept] = await tx
    .select({ keepsTasks: sessions.keepsTasks })
    .from(sessions)
    .where(eq(sessions.id, old.id));
  return async (started: Session | null) => {
    await tx.delete(sessions).where(eq(sessions.id, old.id));
    if (!started || (pushes.length === 0 && !kept?.keepsTasks)) return;
    const [stands] = await tx
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.id, started.id), eq(sessions.userId, old.accountId)))
      .for('key share');
    if (!stands) return;
    if (kept?.keepsTasks) {
      await tx.update(sessions).set({ keepsTasks: true }).where(eq(sessions.id, started.id));
    }
    if (pushes.length === 0) return;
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

/** Has this device's browser keep a copy of the person's own tasks, or not any more (ADR-0050 §1). */
export async function keepTasksHere(
  { db }: { db: Database },
  { id }: Pick<Session, 'id'>,
  keepsTasks: boolean,
) {
  await db.update(sessions).set({ keepsTasks }).where(eq(sessions.id, id));
}

/** Signs this device out, and returns the cookie that clears its session. */
export async function signOut(context: SessionsContext, session: Session): Promise<Cookie[]> {
  await context.db.delete(sessions).where(eq(sessions.id, session.id));
  return [
    {
      name: sessionCookie,
      value: '',
      options: { ...cookieOptions, maxAge: 0 },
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
