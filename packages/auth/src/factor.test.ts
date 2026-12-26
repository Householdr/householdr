import { recordingLogger } from '@householdr/application/testing';
import { rateLimits, sessions, type JobQueue } from '@householdr/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Cookie } from './cookies';
import { checkFactor, factorChallenge, type Factor } from './factor';
import type { PasskeysContext } from './passkeys';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
  type TestAuthenticator,
  startTestQueue,
} from './testing';

// A factor with each change to how an account signs in (ADR-0028 §3), on a real database
// (TEST-11). Invented accounts (TEST-8).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;

beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
  context = { ...test.context, queue, logger: recordingLogger() };
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});
beforeEach(async () => {
  await test.context.db.delete(rateLimits);
});

const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };
let next = 0;

const headersWith = (cookie: Cookie) =>
  new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });

/** Signs in to `email` with the password: the session, and the cookie that carries it. */
const signIn = async (email: string) => {
  const result = await signInWithPassword(test.context, { email, password }, client);
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const [cookie] = result.cookies;
  if (!cookie) throw new Error('No cookie');
  const { session } = await currentSession(test.context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { session, cookie };
};

/** A new account with a password, signed in. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  return { ...(await signIn(email)), email };
};

/** A new account, signed in, with a passkey of its own authenticator. */
const withPasskey = async () => {
  const person = await signedIn();
  const authenticator = testAuthenticator();
  const added = await addTestPasskey(
    context,
    person.session,
    person.cookie,
    client,
    testPasswordFactor(password),
    authenticator,
  );
  if (!added.ok) throw new Error(`No passkey: ${added.error}`);
  return { ...person, authenticator };
};

/** The sessions of the account `accountId`. */
const sessionsOf = async (accountId: string) =>
  (
    await test.context.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, accountId))
  ).map((row) => row.id);

/** Nothing but the request: no password, no passkey. */
const none: Factor = { headers: new Headers(), client };

describe('checking a password (ADR-0028 §3)', () => {
  it('takes the account’s password, and leaves the session as the only one, as it was', async () => {
    const { session } = await signedIn();
    expect(await checkFactor(context, session, 'email', testPasswordFactor(password))).toEqual({
      ok: true,
    });
    expect(await sessionsOf(session.accountId)).toEqual([session.id]);
  });

  it('asks for a factor when none came, and refuses a wrong password', async () => {
    const { session } = await signedIn();
    expect(await checkFactor(context, session, 'email', none)).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(await checkFactor(context, session, 'email', testPasswordFactor(''))).toEqual({
      ok: false,
      error: 'factor',
    });
    expect(await checkFactor(context, session, 'email', testPasswordFactor('wrong'))).toEqual({
      ok: false,
      error: 'incorrect',
    });
    expect(await sessionsOf(session.accountId)).toEqual([session.id]);
  });

  it('counts a wrong password as a sign-in does, and turns away the next one unchecked', async () => {
    const { session } = await signedIn();
    for (let failure = 0; failure < 6; failure += 1) {
      await checkFactor(context, session, 'password', testPasswordFactor('wrong'));
    }
    expect(
      await checkFactor(context, session, 'password', testPasswordFactor(password)),
    ).toMatchObject({ ok: false, error: 'wait' });
  });

  it('with two-factor on, needs a code from the app or a recovery code, which works once', async () => {
    const person = await signedIn();
    const { session, key, recoveryCodes } = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const [recoveryCode] = recoveryCodes;
    expect(
      await checkFactor(context, session, 'two-factor-off', testPasswordFactor(password)),
    ).toEqual({ ok: false, error: 'incorrect-code' });
    const factor = testPasswordFactor(password, recoveryCode);
    expect(await checkFactor(context, session, 'two-factor-off', factor)).toEqual({ ok: true });
    expect(await checkFactor(context, session, 'two-factor-off', factor)).toEqual({
      ok: false,
      error: 'incorrect-code',
    });
    // The code of the next 30 seconds: the one setting it up just used is refused for a while.
    const code = totpCode(key, Temporal.Now.instant().add({ seconds: 30 }));
    expect(
      await checkFactor(context, session, 'recovery-codes', testPasswordFactor(password, code)),
    ).toEqual({ ok: true });
    expect(await sessionsOf(session.accountId)).toEqual([session.id]);
  });
});

describe('checking a password where the account has a passkey but no two-factor (ADR-0037 §1)', () => {
  const nothing = { ok: false, error: 'incorrect-code' };

  it('needs one of its recovery codes too, which works once', async () => {
    const { session } = await withPasskey();
    const [code] = await giveTestRecoveryCodes(context, session.accountId);
    for (const missing of [undefined, '', '123456', 'AAAA-AAAA-AAAA-AAAA']) {
      const factor = testPasswordFactor(password, missing);
      expect(await checkFactor(context, session, 'add-passkey', factor)).toEqual(nothing);
    }
    const factor = testPasswordFactor(password, code);
    expect(await checkFactor(context, session, 'add-passkey', factor)).toEqual({ ok: true });
    expect(await checkFactor(context, session, 'add-passkey', factor)).toEqual(nothing);
    expect(await sessionsOf(session.accountId)).toEqual([session.id]);
  });

  it('uses up no code with a wrong password', async () => {
    const { session } = await withPasskey();
    const [code] = await giveTestRecoveryCodes(context, session.accountId);
    const wrong = testPasswordFactor('wrong', code);
    expect(await checkFactor(context, session, 'email', wrong)).toEqual({
      ok: false,
      error: 'incorrect',
    });
    const factor = testPasswordFactor(password, code);
    expect(await checkFactor(context, session, 'email', factor)).toEqual({ ok: true });
  });

  it('counts wrong codes as at sign-in, and turns away the next one unchecked', async () => {
    const { session } = await withPasskey();
    const [code] = await giveTestRecoveryCodes(context, session.accountId);
    for (let failure = 0; failure < 6; failure += 1) {
      const wrong = testPasswordFactor(password, 'AAAA-AAAA-AAAA-AAAA');
      await checkFactor(context, session, 'email', wrong);
    }
    expect(
      await checkFactor(context, session, 'email', testPasswordFactor(password, code)),
    ).toMatchObject({ ok: false, error: 'wait' });
  });

  it('keeps the last code for making new ones, uncounted (ADR-0030 §1)', async () => {
    const { session } = await withPasskey();
    const codes = await giveTestRecoveryCodes(context, session.accountId);
    const last = await lastTestRecoveryCode(context, session.accountId, codes);
    const factor = testPasswordFactor(password, last);
    for (let time = 0; time < 7; time += 1) {
      expect(await checkFactor(context, session, 'email', factor)).toEqual({
        ok: false,
        error: 'last-code',
      });
    }
    expect(await checkFactor(context, session, 'recovery-codes', factor)).toEqual({ ok: true });
  });
});

describe('checking a passkey (ADR-0028 §3)', () => {
  /** A passkey's answer to a challenge for `change` of the person's session. */
  const answer = (
    person: { session: Parameters<typeof checkFactor>[1]; cookie: Cookie },
    change: Parameters<typeof checkFactor>[2],
    authenticator: TestAuthenticator,
  ) => testPasskeyFactor(context, person.session, person.cookie, change, authenticator);

  it('takes one of the account’s passkeys, and leaves the session as the only one', async () => {
    const person = await withPasskey();
    const factor = await answer(person, 'email', person.authenticator);
    expect(await checkFactor(context, person.session, 'email', factor)).toEqual({ ok: true });
    expect(await sessionsOf(person.session.accountId)).toEqual([person.session.id]);
  });

  it('refuses an answer given for another change, and every answer the second time', async () => {
    const person = await withPasskey();
    const forPassword = await answer(person, 'password', person.authenticator);
    expect(await checkFactor(context, person.session, 'email', forPassword)).toEqual({
      ok: false,
      error: 'passkey',
    });
    // Used up by the first try, which was for another change.
    expect(await checkFactor(context, person.session, 'password', forPassword)).toEqual({
      ok: false,
      error: 'passkey',
    });
    const forEmail = await answer(person, 'email', person.authenticator);
    expect(await checkFactor(context, person.session, 'email', forEmail)).toEqual({ ok: true });
    expect(await checkFactor(context, person.session, 'email', forEmail)).toEqual({
      ok: false,
      error: 'passkey',
    });
    expect(await sessionsOf(person.session.accountId)).toEqual([person.session.id]);
  });

  it('refuses an answer given for another session of the same account', async () => {
    const person = await withPasskey();
    const other = await signIn(person.email);
    const factor = await answer(other, 'email', person.authenticator);
    expect(await checkFactor(context, person.session, 'email', factor)).toEqual({
      ok: false,
      error: 'passkey',
    });
  });

  it('refuses another account’s passkey, and ends the session the library started', async () => {
    const owner = await withPasskey();
    const other = await signedIn();
    const factor = await answer(other, 'email', owner.authenticator);
    expect(await checkFactor(context, other.session, 'email', factor)).toEqual({
      ok: false,
      error: 'passkey',
    });
    expect(await sessionsOf(owner.session.accountId)).toEqual([owner.session.id]);
    expect(await sessionsOf(other.session.accountId)).toEqual([other.session.id]);
  });

  it('refuses an answer that didn’t verify the person (ADR-0010 §2, clarification)', async () => {
    const person = await withPasskey();
    person.authenticator.verifies = false;
    const factor = await answer(person, 'email', person.authenticator);
    expect(await checkFactor(context, person.session, 'email', factor)).toEqual({
      ok: false,
      error: 'passkey',
    });
    expect(await sessionsOf(person.session.accountId)).toEqual([person.session.id]);
  });

  it('refuses an answer to a challenge over five minutes old', async () => {
    const person = await withPasskey();
    const factor = await answer(person, 'email', person.authenticator);
    const later = { ...context, clock: { now: () => Temporal.Now.instant().add({ minutes: 6 }) } };
    expect(await checkFactor(later, person.session, 'email', factor)).toEqual({
      ok: false,
      error: 'passkey',
    });
  });

  it('refuses what isn’t an answer at all', async () => {
    const { session } = await signedIn();
    for (const passkey of ['not json', '{}', { response: {} }]) {
      expect(await checkFactor(context, session, 'email', { ...none, passkey })).toEqual({
        ok: false,
        error: 'passkey',
      });
    }
  });

  it('gives a challenge only for a change that asks for a factor', async () => {
    const { session, cookie } = await signedIn();
    for (const input of [{ change: 'sign-out' }, {}, null]) {
      expect(await factorChallenge(context, session, headersWith(cookie), input)).toEqual({
        ok: false,
        error: 'invalid',
      });
    }
  });
});
