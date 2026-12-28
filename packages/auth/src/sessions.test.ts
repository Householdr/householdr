import { lockWaits, recordingLogger } from '@householdr/application/testing';
import { accounts, pushSubscriptions, sessions } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { confirmWithPassword } from './passkeys';
import {
  currentSession,
  deleteExpiredSessions,
  replaceSession,
  sessionCookie,
  sessionStands,
  signedInDevices,
  signOut,
  signOutDevice,
  signOutOtherDevices,
  type Session,
} from './sessions';
import { signInWithPassword } from './sign-in';
import { suspendAccount } from './suspension';
import {
  addTestPush,
  createTestAccount,
  giveTestCalendar,
  testPasswordFactor,
  testPushes,
  testSignInContext,
  turnOnTestTwoFactor,
} from './testing';

// The sessions of an account, as the request hook and the security page use them (ADR-0010 §6), on
// a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const password = 'correct horse battery staple';
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const safari =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
let next = 0;

const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  return email;
};

/** The `Cookie` header a browser sends back for `cookies`. */
const cookieHeader = (cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** Signs in to `email` from a browser, and returns the session and its cookies. */
const signIn = async (email: string, userAgent = firefox) => {
  const result = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent },
  );
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const { session } = await currentSession(test.context.auth, cookieHeader(result.cookies));
  if (!session) throw new Error('No session');
  return { session, cookies: result.cookies };
};

const exists = async (session: Session) =>
  (await test.context.db.select().from(sessions).where(eq(sessions.id, session.id))).length > 0;

describe('replaceSession (ADR-0014 §7, clarification)', () => {
  it('waits for a reset that ends every session, and leaves nothing of either', async () => {
    const email = await newAccount();
    const { session: old } = await signIn(email);
    const { session: started, cookies } = await signIn(email);
    await addTestPush(test.context.db, old);
    // A reset holds the account and ends all its sessions, as the new one is about to take over.
    const reset = await test.context.db.$client.connect();
    let replacing;
    try {
      await reset.query('begin');
      await reset.query('select from auth.accounts where id = $1 for update', [old.accountId]);
      replacing = replaceSession(test.context, old, cookies);
      await expect.poll(() => lockWaits(test.context.db), { timeout: 4_000 }).toBe(1);
      await reset.query('delete from auth.sessions where user_id = $1', [old.accountId]);
      await reset.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      reset.release(true);
    }
    await replacing;
    expect(await exists(old)).toBe(false);
    expect(await exists(started)).toBe(false);
    expect(await testPushes(test.context.db, old)).toEqual([]);
  });

  it('ends push with the old session if the new one ended already', async () => {
    const email = await newAccount();
    const { session: old } = await signIn(email);
    const { session: started, cookies } = await signIn(email);
    await addTestPush(test.context.db, old);
    await signOut(test.context, started);
    await replaceSession(test.context, old, cookies);
    expect(await exists(old)).toBe(false);
    expect(await testPushes(test.context.db, old)).toEqual([]);
  });
});

describe('sessionStands (ADR-0019 §1)', () => {
  /** When the session ends, which looking never moves. */
  const expiry = async (session: Session) =>
    (await test.context.db.select().from(sessions).where(eq(sessions.id, session.id)))[0]
      ?.expiresAt;

  it('is so while signed in, however often it is asked, and never makes the session last longer', async () => {
    const { session } = await signIn(await newAccount());
    const ends = await expiry(session);
    expect(await sessionStands(test.context, session)).toBe(true);
    expect(await expiry(session)).toEqual(ends);
  });

  it('ends with signing out, here or from another device, and with expiring', async () => {
    const email = await newAccount();
    const [here, there, third] = [await signIn(email), await signIn(email), await signIn(email)];
    await signOut(test.context, here.session);
    expect(await sessionStands(test.context, here.session)).toBe(false);
    await signOutDevice(test.context, there.session, { session: third.session.id });
    expect(await sessionStands(test.context, third.session)).toBe(false);
    expect(await sessionStands(test.context, there.session)).toBe(true);
    const ends = Temporal.Instant.fromEpochMilliseconds(
      (await expiry(there.session))?.getTime() ?? 0,
    );
    const then = { ...test.context, clock: { now: () => ends } };
    expect(await sessionStands(then, there.session)).toBe(false);
  });

  it('ends with the account being suspended (ADR-0018 §8)', async () => {
    const email = await newAccount();
    const { session } = await signIn(email);
    const suspending = { email, reason: 'taken-over', caseNumber: '1' };
    await suspendAccount(test.context, suspending, { preview: false });
    expect(await sessionStands(test.context, session)).toBe(false);
  });
});

describe('currentSession (ADR-0010 §6)', () => {
  it('finds who the cookie belongs to', async () => {
    const email = await newAccount();
    const { session, cookies } = await signIn(email);
    expect(cookies.map(({ name }) => name)).toEqual([sessionCookie]);
    const found = await currentSession(test.context.auth, cookieHeader(cookies));
    expect(found.session).toEqual(session);
  });

  it('carries the account’s culture as it is now, for how values are written (ADR-0008 §6)', async () => {
    const email = await newAccount();
    const { session, cookies } = await signIn(email);
    expect(session.culture).toBe('en-BE');
    await test.context.db
      .update(accounts)
      .set({ culture: 'nl-NL' })
      .where(eq(accounts.email, email));
    const found = await currentSession(test.context.auth, cookieHeader(cookies));
    expect(found.session?.culture).toBe('nl-NL');
  });

  it('makes a session in use last 30 days again, once a day, with its cookie', async () => {
    const { session, cookies } = await signIn(await newAccount());
    const row = eq(sessions.id, session.id);
    const expiry = async () =>
      (await test.context.db.select().from(sessions).where(row))[0]?.expiresAt.getTime() ?? 0;
    const full = await expiry();
    // The library dates a session from the real time, not the test's clock: move its expiry
    // instead, as if it was signed in so many hours ago. The real time may step a little.
    const usedAfter = async (hours: number) => {
      const expiresAt = new Date(full - hours * 3_600_000);
      await test.context.db.update(sessions).set({ expiresAt }).where(row);
      const found = await currentSession(test.context.auth, cookieHeader(cookies));
      expect(found.session).toEqual(session);
      return { cookies: found.cookies, extended: full - (await expiry()) < 60_000 };
    };
    expect(await usedAfter(23)).toEqual({ cookies: [], extended: false });
    expect(await usedAfter(25)).toMatchObject({
      cookies: [{ name: sessionCookie, options: { maxAge: 2_592_000 } }],
      extended: true,
    });
  });

  describe('at most a year after it started (ADR-0037 §2)', () => {
    const hour = 3_600_000;
    const day = 24 * hour;
    /**
     * A session started `days` ago by the library's real time and last used yesterday, looked up
     * with its cookie: what that gives, and what the row says then.
     */
    const usedAfter = async (days: number, { lastUsed = 25 * hour, ends = 2 * day } = {}) => {
      const signedIn = await signIn(await newAccount());
      const row = eq(sessions.id, signedIn.session.id);
      const createdAt = new Date(Date.now() - days * day);
      await test.context.db
        .update(sessions)
        .set({
          createdAt,
          updatedAt: new Date(Date.now() - lastUsed),
          expiresAt: new Date(Date.now() + ends),
        })
        .where(row);
      const found = await currentSession(test.context.auth, cookieHeader(signedIn.cookies));
      const [kept] = await test.context.db.select().from(sessions).where(row);
      return { ...signedIn, found, kept, lasts: Number(kept?.expiresAt) - createdAt.getTime() };
    };

    it('lasts 30 days more while that is within the year', async () => {
      const { found, lasts } = await usedAfter(300);
      expect(found.cookies).toMatchObject([{ options: { maxAge: 30 * 24 * 60 * 60 } }]);
      expect(Math.round(lasts / hour)).toBe(330 * 24);
    });

    it('lasts no longer than the year, and its cookie as long', async () => {
      const { session, cookies, found, lasts } = await usedAfter(350);
      expect(found.session).toEqual(session);
      expect(lasts).toBe(365 * day);
      expect(found.cookies).toEqual([
        {
          ...cookies[0],
          options: { ...cookies[0]?.options, maxAge: expect.any(Number) as number },
        },
      ]);
      const maxAge = found.cookies[0]?.options.maxAge ?? 0;
      expect(Math.abs(maxAge - 15 * 24 * 60 * 60)).toBeLessThan(60);
    });

    it('is written once a day in its last days too, for the day it was last used', async () => {
      const full = await usedAfter(350, { ends: 15 * day });
      expect(full.lasts).toBe(365 * day);
      expect(Date.now() - Number(full.kept?.updatedAt)).toBeLessThan(hour);
      const again = await currentSession(test.context.auth, cookieHeader(full.cookies));
      expect(again).toEqual({ session: full.session, cookies: [] });
    });

    it('has ended after it, for every way of asking', async () => {
      const { session, found, kept } = await usedAfter(350);
      const [cookie] = found.cookies;
      if (!cookie || !kept) throw new Error('Not extended');
      // Time passes for the row: the year is over now.
      await test.context.db
        .update(sessions)
        .set({
          createdAt: new Date(kept.createdAt.getTime() - 15 * day),
          expiresAt: new Date(kept.expiresAt.getTime() - 15 * day),
        })
        .where(eq(sessions.id, session.id));
      const now = { ...test.context, clock: { now: () => Temporal.Now.instant() } };
      expect(await sessionStands(now, session)).toBe(false);
      expect(await signedInDevices(now, session)).toEqual([]);
      const later = await currentSession(test.context.auth, cookieHeader([cookie]));
      expect(later.session).toBeNull();
      expect(later.cookies[0]).toMatchObject({ name: sessionCookie, options: { maxAge: 0 } });
    });

    it('keeps its year when turning two-factor on puts another session in its place', async () => {
      const { session, cookies, kept } = await usedAfter(350);
      const [cookie] = cookies;
      if (!cookie) throw new Error('No cookie');
      const context = { ...test.context, logger: recordingLogger() };
      const factor = testPasswordFactor(password);
      const { session: next } = await turnOnTestTwoFactor(context, session, cookie, factor);
      const [row] = await test.context.db.select().from(sessions).where(eq(sessions.id, next.id));
      expect(row?.id).not.toBe(session.id);
      expect(row?.expiresAt).toEqual(kept?.expiresAt);
    });

    it('starts a new year by confirming it’s you, which starts another session', async () => {
      const { session, cookies } = await usedAfter(350);
      const client = { address: '192.0.2.1', userAgent: null };
      const context = { ...test.context, logger: recordingLogger() };
      const confirmed = await confirmWithPassword(context, session, { password }, client);
      if (!confirmed.ok) throw new Error(confirmed.error);
      const { session: next } = await currentSession(
        test.context.auth,
        cookieHeader(confirmed.cookies),
      );
      const [row] = await test.context.db
        .select()
        .from(sessions)
        .where(eq(sessions.id, next?.id ?? ''));
      expect(Date.now() - Number(row?.createdAt)).toBeLessThan(hour);
      expect((await currentSession(test.context.auth, cookieHeader(cookies))).session).toBeNull();
    });
  });

  it('finds no one once the session has expired', async () => {
    const { session, cookies } = await signIn(await newAccount());
    await test.context.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 3_600_000) })
      .where(eq(sessions.id, session.id));
    const found = await currentSession(test.context.auth, cookieHeader(cookies));
    expect(found.session).toBeNull();
  });

  it('finds no one without a valid session', async () => {
    expect((await currentSession(test.context.auth, new Headers())).session).toBeNull();
    const forged = cookieHeader([
      { name: sessionCookie, value: 'not-a-token.not-a-signature', options: { path: '/' } },
    ]);
    expect((await currentSession(test.context.auth, forged)).session).toBeNull();
  });
});

describe('the signed-in devices of an account (ADR-0010 §6)', () => {
  it('lists this device first, by browser and system, and no one else’s', async () => {
    const email = await newAccount();
    await signIn(email, safari);
    const { session } = await signIn(email, firefox);
    await signIn(await newAccount());
    const devices = await signedInDevices(test.context, session);
    expect(devices).toMatchObject([
      { id: session.id, browser: 'Firefox', system: 'Linux', current: true },
      { browser: 'Safari', system: 'iOS', current: false },
    ]);
  });

  it('leaves out sessions that have expired', async () => {
    const email = await newAccount();
    const { session } = await signIn(email);
    // The library dates a session from the real time, not the test's clock: go past its own expiry.
    const [row] = await test.context.db
      .select({ expiresAt: sessions.expiresAt })
      .from(sessions)
      .where(eq(sessions.id, session.id));
    if (!row) throw new Error('The session is gone.');
    const later = Temporal.Instant.fromEpochMilliseconds(row.expiresAt.getTime()).add({
      minutes: 1,
    });
    const devices = await signedInDevices(
      { ...test.context, clock: { now: () => later } },
      session,
    );
    expect(devices).toEqual([]);
  });
});

describe('signing devices out (ADR-0010 §6, ADR-0018 §2)', () => {
  it('signs one of the account’s other devices out', async () => {
    const email = await newAccount();
    const phone = await signIn(email, safari);
    const { session } = await signIn(email);
    const hasCalendar = await giveTestCalendar(test.context.db, session.accountId);
    expect(await signOutDevice(test.context, session, { session: phone.session.id })).toEqual({
      ok: true,
    });
    expect(await exists(phone.session)).toBe(false);
    expect(await exists(session)).toBe(true);
    // One device’s end says nothing of the calendar’s address (ADR-0041 §2), nor does this one’s.
    await signOut(test.context, session);
    expect(await hasCalendar()).toBe(true);
  });

  it('never signs out another account’s device', async () => {
    const { session } = await signIn(await newAccount());
    const someoneElse = await signIn(await newAccount());
    expect(await signOutDevice(test.context, session, { session: someoneElse.session.id })).toEqual(
      { ok: false, error: 'not-found' },
    );
    expect(await exists(someoneElse.session)).toBe(true);
    expect(await signOutDevice(test.context, session, { session: 'robin' })).toEqual({
      ok: false,
      error: 'not-found',
    });
  });

  it('signs every other device out, with the calendar’s address, and keeps this one', async () => {
    const email = await newAccount();
    const phone = await signIn(email, safari);
    const tablet = await signIn(email, safari);
    const { session } = await signIn(email);
    const someoneElse = await signIn(await newAccount());
    const hasCalendar = await giveTestCalendar(test.context.db, session.accountId);
    const theirs = await giveTestCalendar(test.context.db, someoneElse.session.accountId);
    await signOutOtherDevices(test.context, session);
    expect([await hasCalendar(), await theirs()]).toEqual([false, true]);
    expect(await exists(phone.session)).toBe(false);
    expect(await exists(tablet.session)).toBe(false);
    expect(await exists(session)).toBe(true);
    expect(await exists(someoneElse.session)).toBe(true);
  });

  it('signs this device out, and clears its cookie', async () => {
    const email = await newAccount();
    const { session, cookies } = await signIn(email);
    expect(await signOut(test.context, session)).toEqual([
      {
        name: sessionCookie,
        value: '',
        options: { path: '/', maxAge: 0, secure: true, httpOnly: true, sameSite: 'lax' },
      },
    ]);
    expect(await exists(session)).toBe(false);
    expect((await currentSession(test.context.auth, cookieHeader(cookies))).session).toBeNull();
  });
});

describe('deleteExpiredSessions (ADR-0012 §5, clarification)', () => {
  it('deletes the sessions that expired, with their push subscriptions, and keeps the others', async () => {
    const { db, clock } = test.context;
    const now = clock.now();
    await db.delete(sessions);
    const email = await newAccount();
    const [expired, valid] = [await signIn(email), await signIn(email)];
    for (const [{ session }, seconds] of [
      [expired, 0],
      [valid, 1],
    ] as const) {
      await db
        .update(sessions)
        .set({ expiresAt: new Date(now.add({ seconds }).epochMilliseconds) })
        .where(eq(sessions.id, session.id));
      await db.insert(pushSubscriptions).values({
        accountId: session.accountId,
        sessionId: session.id,
        endpoint: `https://push.example.org/${session.id}`,
        p256dh: 'key',
        auth: 'secret',
      });
    }
    const at = { db, clock: { now: () => now } };
    expect(await deleteExpiredSessions(at)).toBe(1);
    expect(await exists(expired.session)).toBe(false);
    expect(await exists(valid.session)).toBe(true);
    expect(
      await db.select({ session: pushSubscriptions.sessionId }).from(pushSubscriptions),
    ).toEqual([{ session: valid.session.id }]);
    expect(await deleteExpiredSessions(at)).toBe(0);
  });
});
