import { randomBytes } from 'node:crypto';
import { createHousehold } from '@householdr/application';
import { lockWaits, managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  rateLimits,
  sessions,
  twoFactors,
  type JobQueue,
} from '@householdr/db';
import { symmetricDecrypt } from 'better-auth/crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAuth } from './auth';
import type { Cookie } from './cookies';
import {
  approveDevice,
  askedToSignIn,
  askToSignIn,
  collectSession,
  findAskingDevice,
} from './device-sign-in';
import { accountPasskeys, removePasskey } from './passkeys';
import { currentSession, sessionCookie, sessionStands, type Session } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  addTestPush,
  createTestAccount,
  giveTestCalendar,
  meetingMidway,
  startTestQueue,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testPushes,
  testSessionOf,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
} from './testing';
import {
  accountTwoFactor,
  finishTwoFactor,
  offersTwoFactor,
  replaceRecoveryCodes,
  startTwoFactor,
  turnOffTwoFactor,
  type TwoFactorContext,
} from './two-factor';
import { signInWithCode, useAppCode, usedCodeKey } from './two-factor-sign-in';

// Turning two-factor on and off on the security page (ADR-0010 §2, §3, §6), and how its secrets
// are kept (ADR-0012 §4, ADR-0017 §7), on a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: TwoFactorContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';
const firefoxOnLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefoxOnLinux };
/** Nothing but the request: no password, no passkey (ADR-0028 §3). */
const none = { headers: new Headers(), client };
let next = 0;

/** Request headers carrying `cookies`, as the browser sends them back, from Firefox on Linux. */
const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
    'user-agent': firefoxOnLinux,
  });

/** A new account with a password, signed in: its session, and the cookie that carries it. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const [cookie] = result.cookies;
  if (!cookie) throw new Error('No cookie');
  const { session } = await currentSession(test.context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { session, cookie, email };
};

/** Makes the session's sign-in 11 minutes old, by the context's clock (ADR-0010 §6). */
const signedInLongAgo = async (session: Session) => {
  const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
  await test.context.db.update(sessions).set({ createdAt: at }).where(eq(sessions.id, session.id));
};

/** The kinds of the account e-mails waiting for `accountId`. */
const waiting = async (accountId: string) =>
  (
    await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, accountId))
  ).map((row) => row.kind);

/** Signs in to `email` with the password and then `input`, a code or a recovery code. */
const signInWith = async (email: string, input: { code?: string; recoveryCode?: string }) => {
  const first = await signInWithPassword(test.context, { email, password }, client);
  if (first.ok || first.error !== 'needs-code') throw new Error('No code asked');
  return signInWithCode(context, headersWith(...first.cookies), input, client);
};

/** Waits, at most 10 seconds, until a query waits for the transaction of connection `pid`. */
const waitingFor = async (pid: number) => {
  for (const until = Date.now() + 10_000; Date.now() < until;) {
    const { rows } = await test.context.db.$client.query<{ waiting: number }>(
      'select count(*)::int as waiting from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Nothing waited for the other transaction.');
};

const twoFactorRow = async (accountId: string) => {
  const [row] = await test.context.db
    .select()
    .from(twoFactors)
    .where(eq(twoFactors.userId, accountId));
  return row;
};

describe('turning two-factor on (ADR-0010 §2)', () => {
  it('is offered to an account with a password, and nothing to one without', async () => {
    const person = await signedIn();
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
    const internal = await test.context.auth.$context;
    const passkeysOnly = await internal.internalAdapter.createUser(
      {
        name: 'Robin',
        email: `person-${String(++next)}@example.org`,
        emailVerified: true,
        culture: 'en-BE',
      },
      { method: 'passkey' },
    );
    const { id } = await internal.internalAdapter.createSession(passkeysOnly.id);
    const session = {
      id,
      accountId: passkeysOnly.id,
      name: 'Robin',
      culture: 'en-BE',
      managed: false,
      approved: false,
      keepsTasks: false,
    };
    expect(await accountTwoFactor(context, session)).toBeNull();
    expect(await startTwoFactor(context, session)).toEqual({ ok: false, error: 'unavailable' });
  });

  it('sets up an app with a QR code or a key, for the account’s e-mail address', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { uri, key } = started.setup;
    expect(key).toMatch(/^[A-Z2-7]{52}$/);
    expect(uri).toBe(
      `otpauth://totp/Householdr:${encodeURIComponent(person.email)}?secret=${key}&issuer=Householdr&digits=6&period=30`,
    );
    // Not on until a code from the app is right.
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
  });

  it('needs a right code from the app to finish', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const headers = headersWith(person.cookie);
    const wrong = String((Number(totpCode(started.setup.key)) + 1) % 1_000_000).padStart(6, '0');
    const factor = testPasswordFactor(password);
    for (const code of [wrong, '', 'one two', undefined]) {
      expect(
        await finishTwoFactor(
          context,
          person.session,
          headers,
          { key: started.setup.key, code },
          factor,
        ),
      ).toEqual({
        ok: false,
        error: 'setup-code',
        setup: started.setup,
      });
    }
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
    expect(await waiting(person.session.accountId)).toEqual([]);

    const finished = await finishTwoFactor(
      context,
      person.session,
      headers,
      { key: started.setup.key, code: totpCode(started.setup.key) },
      factor,
    );
    if (!finished.ok) throw new Error(finished.error);
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: true });
    expect(await waiting(person.session.accountId)).toEqual(['two-factor-on']);
  });

  it('leaves push on on this device, also after a wrong code (ADR-0014 §7)', async () => {
    const person = await signedIn();
    const endpoint = `https://push.example.org/${person.session.id}`;
    await addTestPush(test.context.db, person.session);
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    const finish = (code: string) =>
      finishTwoFactor(
        context,
        person.session,
        headersWith(person.cookie),
        { key, code },
        testPasswordFactor(password),
      );
    const right = totpCode(key);
    const wrong = String((Number(right) + 1) % 1_000_000).padStart(6, '0');
    expect((await finish(wrong)).ok).toBe(false);
    expect(await testPushes(test.context.db, person.session)).toEqual([
      { session: person.session.id, endpoint },
    ]);
    const finished = await finish(right);
    if (!finished.ok) throw new Error(finished.error);
    expect(finished.session.id).not.toBe(person.session.id);
    expect(await testPushes(test.context.db, person.session)).toEqual([
      { session: finished.session.id, endpoint },
    ]);
  });

  it('uses up the code that finishes it: signing in needs the next one', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    const now = Temporal.Now.instant();
    const code = totpCode(key, now);
    const finished = await finishTwoFactor(
      context,
      person.session,
      headersWith(person.cookie),
      { key, code },
      testPasswordFactor(password),
    );
    expect(finished.ok).toBe(true);
    expect(await signInWith(person.email, { code })).toEqual({ ok: false, error: 'incorrect' });
    const following = totpCode(key, now.add({ seconds: 30 }));
    expect(await signInWith(person.email, { code: following })).toMatchObject({ ok: true });
  });

  it('refuses a code that is marked already, as sign-in does, and leaves two-factor off', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { setup } = started;
    const now = Temporal.Now.instant();
    const code = totpCode(setup.key, now);
    expect(await useAppCode(context, person.session.accountId, code)).not.toBeNull();
    const finish = (typed: string) =>
      finishTwoFactor(
        context,
        person.session,
        headersWith(person.cookie),
        { key: setup.key, code: typed },
        testPasswordFactor(password),
      );
    expect(await finish(code)).toEqual({ ok: false, error: 'setup-code', setup });
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
    expect(await waiting(person.session.accountId)).toEqual([]);
    // The setup still waits, for the next code.
    expect(await finish(totpCode(setup.key, now.add({ seconds: 30 })))).toMatchObject({ ok: true });
  });

  it('marks no wrong code as used', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { setup } = started;
    const wrong = String((Number(totpCode(setup.key)) + 1) % 1_000_000).padStart(6, '0');
    expect(
      await finishTwoFactor(
        context,
        person.session,
        headersWith(person.cookie),
        { key: setup.key, code: wrong },
        testPasswordFactor(password),
      ),
    ).toEqual({ ok: false, error: 'setup-code', setup });
    const key = usedCodeKey(context, person.session.accountId, wrong);
    expect(await test.context.db.select().from(rateLimits).where(eq(rateLimits.key, key))).toEqual(
      [],
    );
  });

  it('replaces this session with a new one on the same device', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    expect(on.session.id).not.toBe(person.session.id);
    expect(on.cookie).toMatchObject({ name: sessionCookie, options: { httpOnly: true } });
    const rows = await test.context.db
      .select({ id: sessions.id, browser: sessions.browser, system: sessions.system })
      .from(sessions)
      .where(eq(sessions.userId, person.session.accountId));
    expect(rows).toEqual([{ id: on.session.id, browser: 'Firefox', system: 'Linux' }]);
  });

  it('signs the account’s other devices out, and lets no approval be collected (ADR-0037 §1)', async () => {
    const [person, someone] = [await signedIn(), await signedIn()];
    const { email, session } = person;
    const other = await signInWithPassword(test.context, { email, password }, client);
    if (!other.ok) throw new Error(other.error);
    const asked = await askToSignIn(context, undefined, client);
    if (!asked.ok) throw new Error(asked.error);
    const secret = asked.cookie.value;
    const shown = await askedToSignIn(context, secret);
    const found = await findAskingDevice(context, session, shown?.code);
    if (!found.ok) throw new Error(found.error);
    const approved = await approveDevice(
      context,
      session,
      { device: found.device.id, account: 'own' },
      client,
    );
    expect(approved).toEqual({ ok: true });
    const hasCalendar = await giveTestCalendar(context.db, session.accountId);

    const factor = testPasswordFactor(password);
    const on = await turnOnTestTwoFactor(context, session, person.cookie, factor);
    expect(await collectSession(context, secret, client)).toMatchObject({ ok: false });
    const left = await test.context.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, session.accountId));
    expect(left).toEqual([{ id: on.session.id }]);
    // The address of their calendar ends with them (ADR-0041 §2).
    expect(await hasCalendar()).toBe(false);
    expect(await sessionStands(test.context, someone.session)).toBe(true);
  });

  it('leaves the devices of a child whose guardian turns it on signed in (ADR-0037 §1)', async () => {
    const guardian = await signedIn();
    const { auth, db } = test.context;
    const guardians = [guardian.session.accountId];
    const child = await testSessionOf(auth, await managedTestAccount(db, { guardians }));
    const factor = testPasswordFactor(password);
    await turnOnTestTwoFactor(context, guardian.session, guardian.cookie, factor);
    expect(await sessionStands(test.context, child.session)).toBe(true);
  });

  it('keeps the other devices signed in while it isn’t finished', async () => {
    const person = await signedIn();
    const other = await signInWithPassword(test.context, { email: person.email, password }, client);
    if (!other.ok) throw new Error(other.error);
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    const headers = headersWith(person.cookie);
    const wrong = String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, '0');
    const factor = testPasswordFactor(password);
    const input = { key, code: wrong };
    expect((await finishTwoFactor(context, person.session, headers, input, factor)).ok).toBe(false);
    const found = await currentSession(test.context.auth, headersWith(...other.cookies));
    expect(found.session).not.toBeNull();
  });

  it('asks a sign-in under way with only the password for a code too (ADR-0037 §1)', async () => {
    const { session, cookie, email } = await signedIn();
    // Turning it on has done its work, and waits to queue its e-mail.
    const [written, goOn] = [Promise.withResolvers<null>(), Promise.withResolvers<null>()];
    const send = queue.send.bind(queue);
    vi.spyOn(queue, 'send').mockImplementationOnce(async (...args: Parameters<typeof send>) => {
      written.resolve(null);
      await goOn.promise;
      return send(...args);
    });
    const turningOn = turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));
    let signingIn;
    try {
      await Promise.race([written.promise, turningOn]);
      signingIn = signInWithPassword(test.context, { email, password }, client);
      await expect.poll(() => lockWaits(context.db), { timeout: 4_000 }).toBe(1);
    } finally {
      goOn.resolve(null);
      vi.restoreAllMocks();
    }
    const [on, signedInAs] = await Promise.all([turningOn, signingIn]);
    expect(signedInAs).toMatchObject({ ok: false, error: 'needs-code' });
    const left = await test.context.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, session.accountId));
    expect(left).toEqual([{ id: on.session.id }]);
  });

  it('asks for a factor to finish, however recent the sign-in (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const headers = headersWith(person.cookie);
    const code = { key: started.setup.key, code: totpCode(started.setup.key) };
    const { setup } = started;
    expect(await finishTwoFactor(context, person.session, headers, code, none)).toEqual({
      ok: false,
      error: 'factor',
      setup,
    });
    expect(
      await finishTwoFactor(context, person.session, headers, code, testPasswordFactor('wrong')),
    ).toEqual({ ok: false, error: 'incorrect', setup });
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
    expect(await waiting(person.session.accountId)).toEqual([]);
  });

  it('starts with no factor, and finishes with one however old the sign-in', async () => {
    const person = await signedIn();
    await signedInLongAgo(person.session);
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const finished = await finishTwoFactor(
      context,
      person.session,
      headersWith(person.cookie),
      { key: started.setup.key, code: totpCode(started.setup.key) },
      testPasswordFactor(password),
    );
    expect(finished).toMatchObject({ ok: true });
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: true });
  });

  it('takes a passkey of the account as the factor, for this change only', async () => {
    const person = await signedIn();
    const { session, cookie } = person;
    const authenticator = testAuthenticator();
    const factor = testPasswordFactor(password);
    expect(await addTestPasskey(context, session, cookie, client, factor, authenticator)).toEqual({
      ok: true,
    });
    const started = await startTwoFactor(context, session);
    if (!started.ok) throw new Error(started.error);
    const headers = headersWith(cookie);
    const code = { key: started.setup.key, code: totpCode(started.setup.key) };
    const otherChange = await testPasskeyFactor(
      context,
      session,
      cookie,
      'two-factor-off',
      authenticator,
    );
    expect(await finishTwoFactor(context, session, headers, code, otherChange)).toMatchObject({
      ok: false,
      error: 'passkey',
    });
    const right = await testPasskeyFactor(context, session, cookie, 'two-factor-on', authenticator);
    expect(await finishTwoFactor(context, session, headers, code, right)).toMatchObject({
      ok: true,
    });
  });

  it('finishes only a setup that was started, and the latest one', async () => {
    const person = await signedIn();
    const headers = headersWith(person.cookie);
    const factor = testPasswordFactor(password);
    expect(
      await finishTwoFactor(context, person.session, headers, { code: '123456' }, factor),
    ).toEqual({ ok: false, error: 'setup-gone' });
    const first = await startTwoFactor(context, person.session);
    const second = await startTwoFactor(context, person.session);
    if (!first.ok || !second.ok) throw new Error('Not started');
    expect(second.setup.key).not.toBe(first.setup.key);
    expect(
      await finishTwoFactor(
        context,
        person.session,
        headers,
        { key: first.setup.key, code: totpCode(first.setup.key) },
        factor,
      ),
    ).toEqual({ ok: false, error: 'setup-gone' });
    // Once on, it isn't started again.
    await turnOnTestTwoFactor(context, person.session, person.cookie, testPasswordFactor(password));
  });

  it('gives nothing of a setup to whoever doesn’t send its key (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const without = await signedIn();
    const started = await startTwoFactor(context, person.session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    const code = totpCode(key);
    const headers = headersWith(person.cookie);
    for (const factor of [none, testPasswordFactor('wrong'), testPasswordFactor(password)]) {
      for (const sent of [undefined, '', key.slice(1), `${key.slice(1)}A`.toLowerCase()]) {
        const input = { key: sent, code };
        const refused = await finishTwoFactor(context, person.session, headers, input, factor);
        expect(refused).toEqual({ ok: false, error: 'setup-gone' });
        // It doesn't say that one waits: an account without a setup gets the same answer.
        expect(
          await finishTwoFactor(
            context,
            without.session,
            headersWith(without.cookie),
            input,
            factor,
          ),
        ).toEqual(refused);
      }
    }
    expect(await accountTwoFactor(context, person.session)).toEqual({ on: false });
    // The setup itself waits as it was.
    expect(
      await finishTwoFactor(
        context,
        person.session,
        headers,
        { key, code },
        testPasswordFactor(password),
      ),
    ).toMatchObject({ ok: true });
  });

  it('isn’t started again while it is on, and its secret and codes stay as they are', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const before = await twoFactorRow(person.session.accountId);
    expect(await startTwoFactor(context, on.session)).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(await twoFactorRow(person.session.accountId)).toEqual(before);
  });

  it('never replaces two-factor that came on after it was found off', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const before = await twoFactorRow(person.session.accountId);
    // As a start that found two-factor off just before a code turned it on, and writes after.
    await test.context.db
      .update(accounts)
      .set({ twoFactorEnabled: false })
      .where(eq(accounts.id, person.session.accountId));
    expect(await startTwoFactor(context, on.session)).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(await twoFactorRow(person.session.accountId)).toEqual(before);
  });

  it('waits for two-factor coming on, holding the account, and then doesn’t start', async () => {
    const { session } = await signedIn();
    const turning = await test.context.db.$client.connect();
    try {
      // As finishing does, which holds the account and has the library set its flag.
      await turning.query('begin');
      await turning.query('update auth.accounts set two_factor_enabled = true where id = $1', [
        session.accountId,
      ]);
      const turningOn = await turning.query<{ pid: number }>('select pg_backend_pid() as pid');
      const starting = startTwoFactor(context, session);
      await waitingFor(turningOn.rows[0]?.pid ?? 0);
      await turning.query('commit');
      expect(await starting).toEqual({ ok: false, error: 'unavailable' });
    } finally {
      // Never back into the pool, in case its transaction is still open.
      turning.release(true);
    }
    expect(await twoFactorRow(session.accountId)).toBeUndefined();
  });

  it('never turns on the secret of a start in another tab while finishing', async () => {
    const { session, cookie } = await signedIn();
    const first = await startTwoFactor(context, session);
    const old = await twoFactorRow(session.accountId);
    const second = await startTwoFactor(context, session);
    const newer = await twoFactorRow(session.accountId);
    if (!first.ok || !second.ok || !old || !newer) throw new Error('Not started');
    // The first setup again, whose code finishes it while the other tab's start comes in.
    await test.context.db
      .update(twoFactors)
      .set({ secret: old.secret })
      .where(eq(twoFactors.id, old.id));
    const other = await test.context.db.$client.connect();
    let finishing: ReturnType<typeof finishTwoFactor>;
    try {
      // The start holds the account and writes its secret. Its lock is the weaker one, which lets
      // the factor's own check through, so finishing gets as far as it can before the secret changes.
      await other.query('begin');
      await other.query('select 1 from auth.accounts where id = $1 for no key update', [
        session.accountId,
      ]);
      const starting = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
      finishing = finishTwoFactor(
        context,
        session,
        headersWith(cookie),
        { key: first.setup.key, code: totpCode(first.setup.key) },
        testPasswordFactor(password),
      );
      await waitingFor(starting.rows[0]?.pid ?? 0);
      await other.query('update auth.two_factors set secret = $1 where user_id = $2', [
        newer.secret,
        session.accountId,
      ]);
      await other.query('commit');
    } finally {
      // Never back into the pool, in case its transaction is still open.
      other.release(true);
    }
    // The app has the first secret, so its code finishes nothing, and says nothing of the new one.
    expect(await finishing).toEqual({ ok: false, error: 'setup-gone' });
    expect(await accountTwoFactor(context, session)).toEqual({ on: false });
    expect(await twoFactorRow(session.accountId)).toMatchObject({ verified: false });
  });

  it('comes on with the e-mail about it, or not at all', async () => {
    const { session, cookie } = await signedIn();
    const started = await startTwoFactor(context, session);
    if (!started.ok) throw new Error(started.error);
    const before = await twoFactorRow(session.accountId);
    // The e-mail, the last of the change, can't be queued.
    vi.spyOn(queue, 'send').mockRejectedValueOnce(new Error('No queue.'));
    await expect(
      finishTwoFactor(
        context,
        session,
        headersWith(cookie),
        { key: started.setup.key, code: totpCode(started.setup.key) },
        testPasswordFactor(password),
      ),
    ).rejects.toThrow('No queue.');
    expect(await accountTwoFactor(context, session)).toEqual({ on: false });
    expect(await twoFactorRow(session.accountId)).toEqual(before);
    expect((await currentSession(test.context.auth, headersWith(cookie))).session?.id).toBe(
      session.id,
    );
  });
});

describe('the secrets of two-factor (ADR-0012 §4, ADR-0017 §7)', () => {
  it('are kept encrypted with the current TOTP key, never as they are', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const row = await twoFactorRow(person.session.accountId);
    if (!row) throw new Error('No row');
    expect(row.secret).toMatch(/^\$ba\$1\$[0-9a-f]+$/);
    expect(row.backupCodes).toMatch(/^\$ba\$1\$[0-9a-f]+$/);
    expect(JSON.stringify(row)).not.toContain(on.key);
    // The library's own list of recovery codes stays empty (ADR-0030 §1). The TOTP key reads it,
    // and the session secret doesn't.
    const key = test.totpKeys.keys.get(1) ?? '';
    const codes = await symmetricDecrypt({ key, data: row.backupCodes.replace('$ba$1$', '') });
    expect(codes).toBe('[]');
    await expect(
      symmetricDecrypt({ key: test.secret, data: row.secret.replace('$ba$1$', '') }),
    ).rejects.toThrow();
  });

  it('stay readable when a new key version is made current, and new ones use it', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const old = test.totpKeys.keys.get(1) ?? '';
    const rotated = {
      ...context,
      auth: createAuth({
        db: test.context.db,
        baseUrl: 'https://householdr.example.org',
        secret: test.secret,
        totpKeys: {
          current: 2,
          keys: new Map([
            [2, randomBytes(32).toString('base64')],
            [1, old],
          ]),
        },
      }),
    };
    // Sessions are still signed with the same secret, so nobody is signed out.
    expect((await currentSession(rotated.auth, headersWith(on.cookie))).session?.id).toBe(
      on.session.id,
    );
    const first = await signInWithPassword(rotated, { email: person.email, password }, client);
    if (first.ok || first.error !== 'needs-code') throw new Error('No code asked');
    expect(
      await signInWithCode(
        rotated,
        headersWith(...first.cookies),
        { code: totpCode(on.key) },
        client,
      ),
    ).toMatchObject({ ok: true });
    const withCode = testPasswordFactor(password, on.recoveryCodes[0]);
    expect(await turnOffTwoFactor(rotated, on.session, withCode)).toEqual({ ok: true });
    expect(await startTwoFactor(rotated, on.session)).toMatchObject({ ok: true });
    expect((await twoFactorRow(person.session.accountId))?.secret).toMatch(/^\$ba\$2\$/);
  });
});

describe('without TOTP keys (ADR-0010 §2, ADR-0017 §7)', () => {
  /** What the app has on an instance whose operator set no keys. */
  const keyless = () => ({
    ...context,
    auth: createAuth({
      db: test.context.db,
      baseUrl: 'https://householdr.example.org',
      secret: test.secret,
    }),
  });
  /** A person who turned two-factor on while there were keys. */
  const turnedOn = async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    return { ...person, ...on };
  };
  const sessionsOf = (accountId: string) =>
    test.context.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, accountId))
      .orderBy(sessions.id);

  it('isn’t offered, and is with them', async () => {
    expect(await offersTwoFactor(context)).toBe(true);
    expect(await offersTwoFactor(keyless())).toBe(false);
  });

  it('can’t be started, and writes nothing', async () => {
    const { session } = await signedIn();
    expect(await startTwoFactor(keyless(), session)).toEqual({ ok: false, error: 'not-offered' });
    expect(await twoFactorRow(session.accountId)).toBeUndefined();
  });

  it('can’t be finished, for a setup started while there were keys', async () => {
    const { session, cookie } = await signedIn();
    const started = await startTwoFactor(context, session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    expect(
      await finishTwoFactor(
        keyless(),
        session,
        headersWith(cookie),
        { key, code: totpCode(key) },
        testPasswordFactor(password),
      ),
    ).toEqual({ ok: false, error: 'not-offered' });
    expect(await accountTwoFactor(context, session)).toEqual({ on: false });
    expect(await waiting(session.accountId)).toEqual([]);
  });

  it('still makes new recovery codes, which every account has (ADR-0030 §1)', async () => {
    const { session } = await signedIn();
    expect(
      await replaceRecoveryCodes(keyless(), session, testPasswordFactor(password)),
    ).toMatchObject({ ok: true });
  });

  it('never signs in with the password alone once it is on, nor with a code nobody can check', async () => {
    const { session, email, key, recoveryCodes } = await turnedOn();
    const before = await sessionsOf(session.accountId);
    for (const code of [{ code: totpCode(key) }, { recoveryCode: recoveryCodes[0] ?? '' }]) {
      const first = await signInWithPassword(keyless(), { email, password }, client);
      if (first.ok || first.error !== 'needs-code') throw new Error('No code asked');
      expect(
        (await currentSession(test.context.auth, headersWith(...first.cookies))).session,
      ).toBeNull();
      await expect(
        signInWithCode(keyless(), headersWith(...first.cookies), code, client),
      ).rejects.toThrow();
    }
    expect(await sessionsOf(session.accountId)).toEqual(before);
    expect(await accountTwoFactor(keyless(), session)).toEqual({ on: true });
  });

  /** A sign-in to `email` without keys, up to the code: the step's request headers. */
  const keylessStep = async (email: string) => {
    const first = await signInWithPassword(keyless(), { email, password }, client);
    if (first.ok || first.error !== 'needs-code') throw new Error('No code asked');
    return headersWith(...first.cookies);
  };

  it.each([
    ['a code from the app', (key: string) => ({ code: totpCode(key) })],
    ['a recovery code', (_: string, codes: string[]) => ({ recoveryCode: codes[0] ?? '' })],
  ])('counts nothing and doesn’t use up %s that can’t be checked', async (_, input) => {
    const { email, key, recoveryCodes } = await turnedOn();
    const typed = input(key, recoveryCodes);
    for (let i = 0; i < 6; i++) {
      await expect(
        signInWithCode(keyless(), await keylessStep(email), typed, client),
      ).rejects.toThrow('Secret');
    }
    // With the keys back it still works, once, and with no wait.
    expect(await signInWith(email, typed)).toMatchObject({ ok: true });
    expect(await signInWith(email, typed)).toEqual({ ok: false, error: 'incorrect' });
  });

  it('still counts a wrong code at the same moment as one that can’t be checked', async () => {
    const { session, email, key } = await turnedOn();
    const wrong = String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, '0');
    // The clock stands still, so each pair is counted at one moment.
    for (const counted of [1, 2]) {
      const [, answer] = await Promise.all([
        expect(
          signInWithCode(keyless(), await keylessStep(email), { code: totpCode(key) }, client),
        ).rejects.toThrow('Secret'),
        signInWith(email, { code: wrong }),
      ]);
      expect(answer).toEqual({ ok: false, error: 'incorrect' });
      const [row] = await test.context.db
        .select()
        .from(rateLimits)
        .where(eq(rateLimits.key, context.counterKey('sign-in:account', session.accountId)));
      expect(row?.count).toBe(counted);
      expect(row?.expiresAt.getTime()).toBeGreaterThan(context.clock.now().epochMilliseconds);
    }
  });

  it('can still be turned off with a passkey, which needs no key', async () => {
    const { session, cookie, recoveryCodes } = await turnedOn();
    const device = testAuthenticator();
    const withCode = testPasswordFactor(password, recoveryCodes[0]);
    await addTestPasskey(context, session, cookie, client, withCode, device);
    const factor = await testPasskeyFactor(keyless(), session, cookie, 'two-factor-off', device);
    expect(await turnOffTwoFactor(keyless(), session, factor)).toEqual({ ok: true });
    expect(await accountTwoFactor(context, session)).toEqual({ on: false });
  });
});

describe('turning two-factor off (ADR-0010 §2, §3, ADR-0028 §3)', () => {
  it('lets the password sign in on its own again, and e-mails the member', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const withCode = testPasswordFactor(password, on.recoveryCodes[0]);
    expect(await turnOffTwoFactor(context, on.session, withCode)).toEqual({ ok: true });
    expect(await accountTwoFactor(context, on.session)).toEqual({ on: false });
    expect(await twoFactorRow(person.session.accountId)).toBeUndefined();
    expect(await waiting(person.session.accountId)).toEqual(['two-factor-on', 'two-factor-off']);
    expect(
      await signInWithPassword(test.context, { email: person.email, password }, client),
    ).toMatchObject({ ok: true });
    // Already off: nothing changes, and nobody is e-mailed again.
    expect(await turnOffTwoFactor(context, on.session, testPasswordFactor(password))).toEqual({
      ok: true,
    });
    expect(await waiting(person.session.accountId)).toHaveLength(2);
  });

  it('asks for the password and a code however recent the sign-in (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    expect(await turnOffTwoFactor(context, on.session, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(await turnOffTwoFactor(context, on.session, testPasswordFactor(password))).toEqual({
      ok: false,
      error: 'incorrect-code',
    });
    expect(await accountTwoFactor(context, on.session)).toEqual({ on: true });
  });

  it('refuses a head without a passkey, who must keep two factors (ADR-0010 §3)', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const created = await createHousehold(
      {
        db: test.context.db,
        actor: { account: person.session.accountId, twoFactor: true },
        account: { id: person.session.accountId, managed: false, guardians: [] },
      },
      {
        name: 'Ash Lane',
        headName: 'Robin',
        country: 'BE',
        timeZone: 'Europe/Brussels',
        language: 'en',
        weekStartDay: 1,
        adult: true,
      },
    );
    expect(created.ok).toBe(true);
    const [first, second] = on.recoveryCodes;
    expect(
      await turnOffTwoFactor(context, on.session, testPasswordFactor(password, first)),
    ).toEqual({ ok: false, error: 'head' });
    expect(await accountTwoFactor(context, on.session)).toEqual({ on: true });
    expect(await waiting(person.session.accountId)).toEqual(['two-factor-on']);
    // With a passkey, the head keeps two factors without it.
    expect(
      await addTestPasskey(
        context,
        on.session,
        on.cookie,
        client,
        testPasswordFactor(password, totpCode(on.key)),
      ),
    ).toEqual({ ok: true });
    expect(
      await turnOffTwoFactor(context, on.session, testPasswordFactor(password, second)),
    ).toEqual({ ok: true });
  });
});

describe('a head’s two factors, changed twice at once (ADR-0010 §3)', () => {
  it('keeps one: removing the last passkey and turning TOTP off wait for each other', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const authenticator = testAuthenticator();
    expect(
      await addTestPasskey(
        context,
        on.session,
        on.cookie,
        client,
        testPasswordFactor(password, totpCode(on.key)),
        authenticator,
      ),
    ).toEqual({
      ok: true,
    });
    const created = await createHousehold(
      {
        db: test.context.db,
        actor: { account: person.session.accountId, twoFactor: true },
        account: { id: person.session.accountId, managed: false, guardians: [] },
      },
      {
        name: 'Ash Lane',
        headName: 'Robin',
        country: 'BE',
        timeZone: 'Europe/Brussels',
        language: 'en',
        weekStartDay: 1,
        adult: true,
      },
    );
    expect(created.ok).toBe(true);
    const [passkey] = await accountPasskeys(context, on.session);
    if (!passkey) throw new Error('No passkey');
    // Each alone is allowed, as the other factor stays; both at once, only the first.
    // Each with a factor of its own: the passkey, and the password with a recovery code.
    const { session, cookie } = on;
    const itself = await testPasskeyFactor(
      context,
      session,
      cookie,
      'remove-passkey',
      authenticator,
    );
    const results = await Promise.all([
      removePasskey(context, session, { passkey: passkey.id }, itself),
      turnOffTwoFactor(context, session, testPasswordFactor(password, on.recoveryCodes[0])),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, error: 'head' });
    const left = {
      passkeys: (await accountPasskeys(context, on.session)).length,
      totp: (await accountTwoFactor(context, on.session))?.on,
    };
    expect(left.passkeys === 1 || left.totp === true).toBe(true);
  });
});

describe('new recovery codes (ADR-0028 §3, ADR-0030 §1)', () => {
  it('replace the old ones, which stop working, and e-mail the member', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const withCode = testPasswordFactor(password, on.recoveryCodes[1]);
    const replaced = await replaceRecoveryCodes(context, on.session, withCode);
    if (!replaced.ok) throw new Error(replaced.error);
    expect(replaced.recoveryCodes).toHaveLength(10);
    expect(replaced.recoveryCodes).not.toContain(on.recoveryCodes[0]);
    expect(await waiting(person.session.accountId)).toEqual([
      'two-factor-on',
      'recovery-codes-changed',
    ]);
    expect(
      await signInWith(person.email, { recoveryCode: on.recoveryCodes[0] ?? '' }),
    ).toMatchObject({ ok: false, error: 'incorrect' });
    expect(
      await signInWith(person.email, { recoveryCode: replaced.recoveryCodes[0] ?? '' }),
    ).toMatchObject({ ok: true });
  });

  it('ask for the password and a code however recent the sign-in (ADR-0028 §3)', async () => {
    const person = await signedIn();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    expect(await replaceRecoveryCodes(context, on.session, none)).toEqual({
      ok: false,
      error: 'factor',
    });
    const wrong = testPasswordFactor('not the password', on.recoveryCodes[0]);
    expect(await replaceRecoveryCodes(context, on.session, wrong)).toEqual({
      ok: false,
      error: 'incorrect',
    });
  });

  it('are made while two-factor is off too (ADR-0030 §1)', async () => {
    const person = await signedIn();
    expect(
      await replaceRecoveryCodes(context, person.session, testPasswordFactor(password)),
    ).toMatchObject({ ok: true });
    const [account] = await test.context.db
      .select({ on: accounts.twoFactorEnabled })
      .from(accounts)
      .where(eq(accounts.id, person.session.accountId));
    expect(account?.on).toBe(false);
  });
});

describe('two changes to two-factor at the same moment', () => {
  const done = { status: 'fulfilled', value: { ok: true } };

  /** Another session of the account of `email`, as on a second device. */
  const elsewhere = async (email: string) => {
    const result = await signInWithPassword(test.context, { email, password }, client);
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    const { session } = await currentSession(test.context.auth, headersWith(...result.cookies));
    if (!session) throw new Error('No session');
    return session;
  };

  /** Turning two-factor on in a new account, from the code on, and a second session of it. */
  const finishing = async () => {
    const { session, cookie, email } = await signedIn();
    const other = await elsewhere(email);
    const started = await startTwoFactor(context, session);
    if (!started.ok) throw new Error(started.error);
    const { key } = started.setup;
    const input = { key, code: totpCode(key) };
    const factor = testPasswordFactor(password);
    return {
      other,
      finish: () => finishTwoFactor(context, session, headersWith(cookie), input, factor),
    };
  };

  it('makes new recovery codes, and then turns it off', async () => {
    const person = await signedIn();
    const { session, recoveryCodes, key } = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    expect(
      await meetingMidway(
        test.context.db,
        () =>
          replaceRecoveryCodes(context, session, testPasswordFactor(password, recoveryCodes[0])),
        () => turnOffTwoFactor(context, session, testPasswordFactor(password, totpCode(key))),
      ),
    ).toMatchObject([done, done]);
    expect(await accountTwoFactor(context, session)).toEqual({ on: false });
    expect(await waiting(session.accountId)).toEqual([
      'two-factor-on',
      'recovery-codes-changed',
      'two-factor-off',
    ]);
  });

  // The other device is signed out by then, and its password alone is no factor any more (ADR-0037 §1).
  const tooLate = { status: 'fulfilled', value: { ok: false, error: 'incorrect-code' } };

  it('finishes turning it on, and then no longer turns it off from the other device', async () => {
    const { other, finish } = await finishing();
    expect(
      await meetingMidway(test.context.db, finish, () =>
        turnOffTwoFactor(context, other, testPasswordFactor(password)),
      ),
    ).toMatchObject([done, tooLate]);
    expect(await accountTwoFactor(context, other)).toEqual({ on: true });
    expect(await waiting(other.accountId)).toEqual(['two-factor-on']);
  });

  it('finishes turning it on, and then no longer makes new recovery codes there', async () => {
    const { other, finish } = await finishing();
    expect(
      await meetingMidway(test.context.db, finish, () =>
        replaceRecoveryCodes(context, other, testPasswordFactor(password)),
      ),
    ).toMatchObject([done, tooLate]);
    expect(await accountTwoFactor(context, other)).toEqual({ on: true });
    expect(await waiting(other.accountId)).toEqual(['two-factor-on']);
  });
});
