import { randomUUID } from 'node:crypto';
import { recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  accounts,
  credentials,
  knownBrowsers,
  passkeys,
  rateLimits,
  recoveryCodes,
  sessions,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prepareAccountEmail } from './account-emails';
import { recoverWithCode } from './code-recovery';
import type { Cookie } from './cookies';
import { approveDevice } from './device-sign-in';
import { checkFactor } from './factor';
import { rememberBrowser } from './known-browsers';
import { recoverWithPasskey, recoversPasskey, recoveryPasskeyOptions } from './passkey-recovery';
import type { PasskeysContext } from './passkeys';
import { changePassword } from './password-change';
import { requestPasswordReset, resetLink, setNewPassword } from './password-reset';
import { currentSession } from './sessions';
import { signInWithPassword, type Client } from './sign-in';
import { suspendAccount } from './suspension';
import {
  addTestPasskey,
  createTestAccount,
  giveTestCalendar,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  startTestQueue,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSignInContext,
  type TestAuthenticator,
} from './testing';
import { startTwoFactor } from './two-factor';

// Getting back into an account with its e-mail address and a recovery code (ADR-0030 §1), on a real
// database (TEST-11).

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
beforeEach(() => test.context.db.delete(rateLimits));

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';
const newPassword = 'a whole new password';
const client: Client = { address: '192.0.2.1', userAgent: null };
let next = 0;

const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** An account with ten codes, signed in on one device. */
const person = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(context.auth, { email, password });
  const codes = await giveTestRecoveryCodes(context, id);
  const signedIn = await signInWithPassword(context, { email, password }, client);
  const [cookie] = signedIn.ok ? signedIn.cookies : [];
  if (!cookie) throw new Error('Not signed in');
  const { session } = await currentSession(context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { id, email, codes, cookie, session };
};

/** The token for `email` and `code`. */
const tokenFor = async (email: string, code = '') => {
  const result = await recoverWithCode(context, { email, code }, client);
  if (!result.ok) throw new Error(result.error);
  return result.token;
};

/** Adds a passkey with `token`, as the page does. */
const recoverHere = async (token: string) => {
  const started = await recoveryPasskeyOptions(context, token, {});
  if (!started.ok) throw new Error(started.error);
  const response = testAuthenticator().register(
    started.options as Parameters<TestAuthenticator['register']>[0],
    site,
  );
  const headers = headersWith(...started.cookies);
  return recoverWithPasskey(context, token, headers, { response }, client);
};

/** How the account stands: its sessions, passkeys and codes, and the e-mails waiting for it. */
const standing = async (id: string) => {
  const { db } = context;
  const emails = await db.select().from(accountEmails).where(eq(accountEmails.accountId, id));
  return {
    sessions: await db.$count(sessions, eq(sessions.userId, id)),
    passkeys: await db.$count(passkeys, eq(passkeys.userId, id)),
    codes: await db.$count(recoveryCodes, eq(recoveryCodes.accountId, id)),
    emails: emails.map(({ kind }) => kind),
  };
};

const asInstant = (date: Date | null | undefined) =>
  Temporal.Instant.fromEpochMilliseconds(date?.getTime() ?? 0);

const incorrect = { ok: false, error: 'incorrect' };
const expired = { ok: false, error: 'expired' };

describe('getting back in with a recovery code (ADR-0030 §1)', () => {
  it('sets a new password, ends every session and e-mails the address', async () => {
    const { id, email, codes } = await person();
    const hasCalendar = await giveTestCalendar(context.db, id);
    const token = await tokenFor(email.toUpperCase(), codes[0]?.toLowerCase());
    expect(await resetLink(context, token)).toEqual({ email, code: null, undoes: false });
    // Nothing changed yet, so who stops here loses nothing.
    expect(await standing(id)).toEqual({ sessions: 1, passkeys: 0, codes: 10, emails: [] });
    const known = () =>
      context.db.select().from(knownBrowsers).where(eq(knownBrowsers.accountId, id));
    await rememberBrowser(context, id, { browser: 'before' });
    const [before] = await known();
    const here = { ...client, browser: 'here' };
    expect(await setNewPassword(context, { token, password: newPassword }, here)).toEqual({
      ok: true,
    });
    expect(await hasCalendar()).toBe(false);
    // Only the browser it was set in is known from here on (ADR-0010 §2, clarification).
    const after = await known();
    expect(after).toHaveLength(1);
    expect(after[0]?.browserHash).not.toBe(before?.browserHash);
    expect(await standing(id)).toEqual({
      sessions: 0,
      passkeys: 0,
      codes: 9,
      emails: ['recovered-with-code'],
    });
    const signedIn = await signInWithPassword(context, { email, password: newPassword }, client);
    expect(signedIn.ok).toBe(true);
    // Each works once, and so does what it gave.
    expect(await recoverWithCode(context, { email, code: codes[0] }, client)).toEqual(incorrect);
    expect(await setNewPassword(context, { token, password }, client)).toEqual(expired);
  });

  it('is enough with two-factor on, which stays on', async () => {
    const { id, email, codes } = await person();
    await context.db.update(accounts).set({ twoFactorEnabled: true }).where(eq(accounts.id, id));
    const token = await tokenFor(email, codes[0]);
    expect(await resetLink(context, token)).toEqual({ email, code: null, undoes: false });
    expect(await setNewPassword(context, { token, password: newPassword }, client)).toEqual({
      ok: true,
    });
    const [account] = await context.db.select().from(accounts).where(eq(accounts.id, id));
    expect(account?.twoFactorEnabled).toBe(true);
  });

  it('adds a new passkey instead, also with two-factor on', async () => {
    const { id, email, codes, session, cookie } = await person();
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    await context.db.update(accounts).set({ twoFactorEnabled: true }).where(eq(accounts.id, id));
    await context.db.delete(accountEmails).where(eq(accountEmails.accountId, id));
    const token = await tokenFor(email, await lastTestRecoveryCode(context, id, codes));
    expect(await recoversPasskey(context, token)).toBe(true);
    const hasCalendar = await giveTestCalendar(context.db, id);
    const added = await recoverHere(token);
    if (!added.ok) throw new Error(added.error);
    expect(await hasCalendar()).toBe(false);
    // It was the last one, so there are ten new ones.
    expect(added.recoveryCodes).toHaveLength(10);
    expect(await standing(id)).toEqual({
      sessions: 0,
      passkeys: 2,
      codes: 10,
      emails: ['recovery-codes-changed', 'recovered-with-code'],
    });
  });

  it('gives ten new codes with a new password after the last one', async () => {
    const { id, email, codes } = await person();
    const token = await tokenFor(email, await lastTestRecoveryCode(context, id, codes));
    const saved = await setNewPassword(context, { token, password: newPassword }, client);
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.recoveryCodes).toHaveLength(10);
    expect(await standing(id)).toMatchObject({
      emails: ['recovery-codes-changed', 'recovered-with-code'],
    });
  });

  it('leaves the other codes of an account without a way in, with a password or a passkey (§2)', async () => {
    for (const way of ['password', 'passkey'] as const) {
      const { id, email, codes } = await person();
      await context.db.delete(credentials).where(eq(credentials.userId, id));
      const token = await tokenFor(email, codes[0]);
      const made =
        way === 'password'
          ? await setNewPassword(context, { token, password: newPassword }, client)
          : await recoverHere(token);
      expect(made).toEqual({ ok: true });
      expect(await standing(id)).toMatchObject({ codes: 9, emails: ['recovered-with-code'] });
    }
  });

  it('uses a code once when it got in twice, and changes nothing the second time', async () => {
    const { id, email, codes } = await person();
    const [one, other] = [await tokenFor(email, codes[0]), await tokenFor(email, codes[0])];
    const results = await Promise.all(
      [one, other].map((token) =>
        setNewPassword(context, { token, password: newPassword }, client),
      ),
    );
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual(expired);
    expect(await standing(id)).toMatchObject({ codes: 9, emails: ['recovered-with-code'] });
  });

  it('stops once new codes replaced the one that came', async () => {
    const { id, email, codes } = await person();
    const token = await tokenFor(email, codes[0]);
    await giveTestRecoveryCodes(context, id);
    expect(await setNewPassword(context, { token, password: newPassword }, client)).toEqual(
      expired,
    );
    expect(await standing(id)).toMatchObject({ sessions: 1, codes: 10, emails: [] });
  });

  it('gets nobody into a suspended account, whose codes stay (ADR-0018 §8)', async () => {
    const { id, email, codes } = await person();
    const token = await tokenFor(email, codes[0]);
    const input = { email, reason: 'taken-over', caseNumber: '1' };
    const suspended = await suspendAccount(context, input, { preview: false });
    expect(suspended).toMatchObject({ ok: true });
    // Only a right code says so.
    expect(await recoverWithCode(context, { email, code: codes[1] }, client)).toEqual({
      ok: false,
      error: 'suspended',
    });
    const wrong = { email, code: 'AAAA-AAAA-AAAA-AAAA' };
    expect(await recoverWithCode(context, wrong, client)).toEqual(incorrect);
    // Nor does one that got in just before.
    expect(await setNewPassword(context, { token, password: newPassword }, client)).toEqual(
      expired,
    );
    expect(await standing(id)).toMatchObject({ codes: 10 });
  });

  it('works for 30 minutes', async () => {
    const { id, email, codes } = await person();
    const token = await tokenFor(email, codes[0]);
    const [row] = await context.db
      .select({ createdAt: verifications.createdAt, expiresAt: verifications.expiresAt })
      .from(verifications)
      .where(like(verifications.value, `${id} %`));
    if (!row) throw new Error('No row');
    const minutes = (row.expiresAt.getTime() - row.createdAt.getTime()) / 60_000;
    expect(Math.round(minutes)).toBe(30);
    const { clock } = context;
    context.clock = { now: () => Temporal.Instant.fromEpochMilliseconds(row.expiresAt.getTime()) };
    try {
      expect(await resetLink(context, token)).toBeNull();
      expect(await setNewPassword(context, { token, password: newPassword }, client)).toEqual(
        expired,
      );
    } finally {
      context.clock = clock;
    }
    expect(await standing(id)).toMatchObject({ sessions: 1, codes: 10 });
  });

  it('answers the same for a wrong code and an address without an account, and counts both', async () => {
    const { email, codes } = await person();
    const nobody = `nobody-${String(++next)}@example.org`;
    const wrong = 'AAAA-AAAA-AAAA-AAAA';
    const at = (address: string) => ({ address, userAgent: null });
    for (const [n, typed] of [email, nobody].entries()) {
      const from = at(`198.51.100.${String(n + 1)}`);
      for (let i = 0; i < 6; i++) {
        const input = { email: typed, code: wrong };
        expect(await recoverWithCode(context, input, from)).toEqual(incorrect);
      }
      // The same count as the password's (ADR-0010 §2, clarification).
      const wait = { ok: false, error: 'wait' };
      const code = codes[0];
      expect(await recoverWithCode(context, { email: typed, code }, from)).toMatchObject(wait);
      expect(await signInWithPassword(context, { email: typed, password }, from)).toMatchObject(
        wait,
      );
    }
  });

  it('counts nothing for a right code or for what isn’t one', async () => {
    const { email, codes } = await person();
    for (const code of ['', '123456', undefined]) {
      expect(await recoverWithCode(context, { email, code }, client)).toEqual(incorrect);
    }
    await tokenFor(email, codes[0]);
    const counted = await context.db.select().from(rateLimits);
    expect(counted.filter(({ count, key }) => count > 0 && key)).toEqual([]);
  });
});

describe('the 7 days after a recovery with a code (ADR-0030 §2)', () => {
  // By the system's clock, as the library's own times of a passkey are.
  let fixed: PasskeysContext;
  beforeAll(() => {
    fixed = context;
    context = { ...context, clock: { now: () => Temporal.Now.instant() } };
  });
  afterAll(() => {
    context = fixed;
  });

  const passkeysOf = async (id: string) =>
    (await context.db.select().from(passkeys).where(eq(passkeys.userId, id))).map((row) => row.id);

  /**
   * An account with a passkey of its own, recovered with its first code while the clock was `minutes`
   * ahead.
   */
  const recovered = async (minutes = 0) => {
    const { id, email, codes, session, cookie } = await person();
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    const own = await passkeysOf(id);
    const now = () => Temporal.Now.instant().add({ minutes });
    await setNewPassword(
      { ...context, clock: { now } },
      { token: await tokenFor(email, codes[0]), password: newPassword },
      client,
    );
    const signedIn = await signInWithPassword(context, { email, password: newPassword }, client);
    const [since] = signedIn.ok ? signedIn.cookies : [];
    const current = await currentSession(context.auth, headersWith(...(since ? [since] : [])));
    if (!since || !current.session) throw new Error('Not signed in');
    return { id, email, codes, own, cookie: since, session: current.session };
  };

  /** When the account was first recovered, and until when it waits. */
  const waitOf = async (id: string) => {
    const [row] = await context.db
      .select({ since: accounts.recoveredAt, until: accounts.waitsUntil })
      .from(accounts)
      .where(eq(accounts.id, id));
    return row;
  };

  /** A reset link e-mailed to the address. */
  const linkFor = async (id: string, email: string) => {
    await requestPasswordReset(context, { email });
    const [waiting] = await context.db
      .select({ id: accountEmails.id })
      .from(accountEmails)
      .where(and(eq(accountEmails.accountId, id), eq(accountEmails.kind, 'password-reset')));
    const sent = await prepareAccountEmail(context, waiting?.id ?? '');
    if (sent?.kind !== 'password-reset') throw new Error('No link');
    return sent.link.split('/').at(-1) ?? '';
  };

  it('refuses changes to how the account signs in, but for a password and a passkey', async () => {
    const { id, codes, cookie, session } = await recovered();
    // Its passkey stayed, so the password comes with a code (ADR-0037 §1).
    const factor = testPasswordFactor(newPassword, codes[1]);
    const until = asInstant((await waitOf(id))?.until);
    const waits = { ok: false, error: 'recovery-wait' };
    for (const change of [
      'email',
      'remove-passkey',
      'two-factor-on',
      'two-factor-off',
      'recovery-codes',
    ] as const) {
      expect(await checkFactor(context, session, change, factor)).toEqual(waits);
    }
    expect(await startTwoFactor(context, session)).toEqual(waits);
    const device = { device: randomUUID() };
    expect(await approveDevice(context, session, { ...device, account: 'own' }, client)).toEqual(
      waits,
    );
    await addTestPasskey(context, session, cookie, client, factor);
    const another = testPasswordFactor(newPassword, codes[2]);
    expect(await checkFactor(context, session, 'password', another)).toEqual({ ok: true });
    // Once they are over, it is as before.
    const later = { ...context, clock: { now: () => until } };
    const last = testPasswordFactor(newPassword, codes[3]);
    expect(await checkFactor(later, session, 'recovery-codes', last)).toEqual({ ok: true });
  });

  it('keep when the first code was used, also after another', async () => {
    const { id, email, codes } = await recovered();
    const first = await waitOf(id);
    const token = await tokenFor(email, codes[1]);
    await setNewPassword(context, { token, password }, client);
    const second = await waitOf(id);
    expect(second?.since).toEqual(first?.since);
    expect(second?.until?.getTime()).toBeGreaterThan(first?.until?.getTime() ?? 0);
  });

  it('are undone by a link from an e-mail, with a new password', async () => {
    const { id, email, codes, own, cookie, session } = await recovered();
    const factor = testPasswordFactor(newPassword, codes[1]);
    await addTestPasskey(context, session, cookie, client, factor);
    const token = await linkFor(id, email);
    // Its page says so first.
    expect(await resetLink(context, token)).toEqual({ email, code: null, undoes: true });
    const hasCalendar = await giveTestCalendar(context.db, id);
    const result = await setNewPassword(
      context,
      { token, password: 'one of my own again' },
      client,
    );
    if (!result.ok) throw new Error(result.error);
    expect(result.recoveryCodes).toHaveLength(10);
    expect(await hasCalendar()).toBe(false);
    // The one from before is still there, and only that one.
    expect(await passkeysOf(id)).toEqual(own);
    expect(await waitOf(id)).toEqual({ since: null, until: null });
    const signIn = (typed: string) =>
      signInWithPassword(context, { email, password: typed }, client);
    expect(await signIn(newPassword)).toMatchObject({ ok: false });
    expect(await signIn('one of my own again')).toMatchObject({ ok: true });
    expect(await recoverWithCode(context, { email, code: codes[2] }, client)).toEqual(incorrect);
    expect((await standing(id)).emails).toContain('recovery-codes-changed');
  });

  it('are undone with a new passkey too, which leaves no password set since', async () => {
    const { id, email, own } = await recovered();
    const token = await linkFor(id, email);
    const started = await recoveryPasskeyOptions(context, token, {});
    if (!started.ok) throw new Error(started.error);
    const response = testAuthenticator().register(
      started.options as Parameters<TestAuthenticator['register']>[0],
      site,
    );
    const headers = headersWith(...started.cookies);
    const hasCalendar = await giveTestCalendar(context.db, id);
    const added = await recoverWithPasskey(context, token, headers, { response }, client);
    if (!added.ok) throw new Error(added.error);
    expect(added.recoveryCodes).toHaveLength(10);
    expect(await hasCalendar()).toBe(false);
    const left = await passkeysOf(id);
    expect(left).toHaveLength(2);
    expect(left).toEqual(expect.arrayContaining(own));
    const signIn = await signInWithPassword(context, { email, password: newPassword }, client);
    expect(signIn).toMatchObject({ ok: false });
  });

  describe.each([-10, 10])('when the clock was %d minutes ahead at the recovery', (minutes) => {
    /** Sets a new passkey with `token`, by the clock of `now`. */
    const setPasskey = async (token: string, now = context.clock.now) => {
      const started = await recoveryPasskeyOptions(context, token, {});
      if (!started.ok) throw new Error(started.error);
      const response = testAuthenticator().register(
        started.options as Parameters<TestAuthenticator['register']>[0],
        site,
      );
      const headers = headersWith(...started.cookies);
      const by = { ...context, clock: { now } };
      const set = await recoverWithPasskey(by, token, headers, { response }, client);
      if (!set.ok) throw new Error(set.error);
    };

    /** Undoes the recovery with a new passkey, and expects only that and `own` to be left. */
    const undo = async (id: string, email: string, own: string[]) => {
      const before = await passkeysOf(id);
      await setPasskey(await linkFor(id, email));
      const left = await passkeysOf(id);
      expect(left).toHaveLength(own.length + 1);
      expect(left.filter((passkey) => before.includes(passkey))).toEqual(own);
      expect(await context.db.$count(credentials, eq(credentials.userId, id))).toBe(0);
    };

    it('undoes its password', async () => {
      const { id, email, own } = await recovered(minutes);
      await undo(id, email, own);
    });

    it('undoes its passkey', async () => {
      const { id, email, codes, session, cookie } = await person();
      await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
      const own = await passkeysOf(id);
      await context.db.delete(credentials).where(eq(credentials.userId, id));
      const now = () => Temporal.Now.instant().add({ minutes });
      await setPasskey(await tokenFor(email, codes[0]), now);
      expect(await passkeysOf(id)).toHaveLength(2);
      await undo(id, email, own);
    });

    it.each(['another', 'a first'])('undoes a passkey and %s password set since', async (which) => {
      const { id, email, codes, own, cookie, session } = await recovered(minutes);
      const added = testAuthenticator();
      const factor = testPasswordFactor(newPassword, codes[1]);
      await addTestPasskey(context, session, cookie, client, factor, added);
      expect(await passkeysOf(id)).toHaveLength(2);
      if (which === 'a first') {
        await context.db.delete(credentials).where(eq(credentials.userId, id));
      }
      const byPasskey = await testPasskeyFactor(context, session, cookie, 'password', added);
      const typed = { password: 'another password since' };
      expect(await changePassword(context, session, typed, byPasskey)).toEqual({ ok: true });
      await undo(id, email, own);
    });
  });

  it('need a code for a new passkey once they are over, also when it was started in them', async () => {
    const { id, email } = await recovered();
    const token = await linkFor(id, email);
    const started = await recoveryPasskeyOptions(context, token, {});
    if (!started.ok) throw new Error(started.error);
    const response = testAuthenticator().register(
      started.options as Parameters<TestAuthenticator['register']>[0],
      site,
    );
    const over = Temporal.Now.instant().subtract({ minutes: 1 });
    await context.db
      .update(accounts)
      .set({ waitsUntil: new Date(over.epochMilliseconds) })
      .where(eq(accounts.id, id));
    const headers = headersWith(...started.cookies);
    expect(await recoverWithPasskey(context, token, headers, { response }, client)).toEqual({
      ok: false,
      error: 'needs-code',
    });
    expect(await standing(id)).toMatchObject({ passkeys: 1, sessions: 1 });
  });

  it('leave everything once they are over, as a link does for anyone', async () => {
    const { id, email, codes } = await recovered();
    const token = await linkFor(id, email);
    const over = Temporal.Now.instant().subtract({ minutes: 1 });
    await context.db
      .update(accounts)
      .set({ waitsUntil: new Date(over.epochMilliseconds) })
      .where(eq(accounts.id, id));
    expect(await resetLink(context, token)).toMatchObject({ undoes: false, code: 'recovery' });
    // The link asks for a code again, as the account has a passkey (ADR-0037 §1).
    expect(await setNewPassword(context, { token, password }, client)).toEqual({
      ok: false,
      error: 'needs-code',
    });
    const withCode = { token, password, code: codes[1] };
    expect(await setNewPassword(context, withCode, client)).toEqual({ ok: true });
    expect(await standing(id)).toMatchObject({ passkeys: 1, codes: 8 });
  });
});
