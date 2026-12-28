import { recordingLogger } from '@householdr/application/testing';
import {
  accountEmails,
  passkeys,
  rateLimits,
  sessions,
  verifications,
  type JobQueue,
} from '@householdr/db';
import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareAccountEmail, startEmailChange } from './account-emails';
import { createAuth } from './auth';
import type { Cookie } from './cookies';
import { passkeyChallenge, signInWithPasskey } from './passkey-sign-in';
import { recoverWithPasskey, recoversPasskey, recoveryPasskeyOptions } from './passkey-recovery';
import type { PasskeysContext } from './passkeys';
import { requestPasswordReset, resetLink, setNewPassword } from './password-reset';
import { currentSession } from './sessions';
import { signInWithPassword } from './sign-in';
import {
  addTestPasskey,
  createTestAccount,
  giveTestCalendar,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  startTestQueue,
  testAuthenticator,
  testPasswordFactor,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
  type TestAuthenticator,
} from './testing';

// Registering a new passkey with a reset link (ADR-0010 §8), on a real database (TEST-11).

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
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefox };
let next = 0;

const headersWith = (...cookies: Cookie[]) =>
  new Headers({
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });

/** An account with a password, signed in: its session and the cookie that carries it. */
const signedIn = async () => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(context, { email, password }, client);
  const cookie = result.ok ? result.cookies[0] : undefined;
  if (!cookie) throw new Error('Not signed in');
  const { session } = await currentSession(context.auth, headersWith(cookie));
  if (!session) throw new Error('No session');
  return { id, email, session, cookie };
};

/** The token of a new reset link for the account, as the worker would send it. */
const linkFor = async ({ id, email }: { id: string; email: string }) => {
  await requestPasswordReset(context, { email });
  const [row] = await test.context.db
    .select({ id: accountEmails.id })
    .from(accountEmails)
    .where(and(eq(accountEmails.accountId, id), eq(accountEmails.kind, 'password-reset')));
  const prepared = await prepareAccountEmail(test.context, row?.id ?? '');
  if (prepared?.kind !== 'password-reset') throw new Error('No link');
  await test.context.db.delete(accountEmails).where(eq(accountEmails.accountId, id));
  return prepared.link.split('/').at(-1) ?? '';
};

/**
 * An account with a password and the passkey its holder lost, still signed in, its link and its
 * recovery codes.
 */
const lost = async () => {
  const person = await signedIn();
  const factor = testPasswordFactor(password);
  const added = await addTestPasskey(context, person.session, person.cookie, client, factor);
  if (!added.ok) throw new Error(`No passkey: ${added.error}`);
  const codes = await giveTestRecoveryCodes(context, person.id);
  return { ...person, token: await linkFor(person), codes };
};

/** The same, with two-factor on: also the app's key and the recovery codes. */
const lostWithTwoFactor = async () => {
  const person = await lost();
  const factor = testPasswordFactor(password, person.codes[0]);
  const on = await turnOnTestTwoFactor(context, person.session, person.cookie, factor);
  await test.context.db.delete(accountEmails).where(eq(accountEmails.accountId, person.id));
  return { ...person, session: on.session, key: on.key, recoveryCodes: on.recoveryCodes };
};

type Options = Parameters<TestAuthenticator['register']>[0];

/** Starts with the link of `token`, and has `device` make the passkey: what the browser sends. */
const made = async (token: string, code = '', device = testAuthenticator()) => {
  const started = await recoveryPasskeyOptions(context, token, { code });
  if (!started.ok) throw new Error(`Not started: ${started.error}`);
  const response = device.register(started.options as Options, site);
  return { device, headers: headersWith(...started.cookies), input: { response } };
};

const recover = (token: string, { headers, input }: Awaited<ReturnType<typeof made>>) =>
  recoverWithPasskey(context, token, headers, input, client);

/** How the account stands: its passkeys, its sessions and the account e-mails waiting for it. */
const standing = async (accountId: string) => ({
  passkeys: (await test.context.db.select().from(passkeys).where(eq(passkeys.userId, accountId)))
    .length,
  sessions: (await test.context.db.select().from(sessions).where(eq(sessions.userId, accountId)))
    .length,
  emails: (
    await test.context.db
      .select({ kind: accountEmails.kind })
      .from(accountEmails)
      .where(eq(accountEmails.accountId, accountId))
  ).map(({ kind }) => kind),
});

/** Whether `device` signs in to the account. */
const signsIn = async (device: TestAuthenticator, accountId: string) => {
  const { options, cookies } = await passkeyChallenge(context, new Headers());
  const response = device.authenticate(
    options as Parameters<TestAuthenticator['authenticate']>[0],
    site,
  );
  const result = await signInWithPasskey(context, headersWith(...cookies), { response }, client);
  if (!result.ok) return false;
  const { session } = await currentSession(context.auth, headersWith(...result.cookies));
  return session?.accountId === accountId;
};

const codeNow = (key: string) => totpCode(key, test.context.clock.now());
const wrongCode = (key: string) => String((Number(codeNow(key)) + 1) % 1_000_000).padStart(6, '0');

describe('registering a new passkey with a reset link (ADR-0010 §8)', () => {
  it('registers it, ends every session and the calendar’s address, and e-mails the member', async () => {
    const { id, token, codes } = await lost();
    const hasCalendar = await giveTestCalendar(test.context.db, id);
    expect(await recoversPasskey(context, token)).toBe(true);
    const passkey = await made(token, codes[0]);
    expect(await hasCalendar()).toBe(true);
    expect(await recover(token, passkey)).toEqual({ ok: true });
    expect(await hasCalendar()).toBe(false);
    expect(await standing(id)).toEqual({
      passkeys: 2,
      sessions: 0,
      emails: ['passkey-recovered'],
    });
    const rows = await test.context.db.select().from(passkeys).where(eq(passkeys.userId, id));
    expect(rows).toContainEqual(expect.objectContaining({ browser: 'Firefox', system: 'Linux' }));
    expect(await signsIn(passkey.device, id)).toBe(true);
  });

  it('works once, for a passkey or for a password', async () => {
    const { id, token, codes } = await lost();
    const [first, second] = [await made(token, codes[0]), await made(token, codes[1])];
    expect(await recover(token, first)).toEqual({ ok: true });
    expect(await recover(token, second)).toEqual({ ok: false, error: 'expired' });
    expect(await recoversPasskey(context, token)).toBe(false);
    expect(await recoveryPasskeyOptions(context, token, {})).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await setNewPassword(context, { token, password: 'a whole new password' })).toEqual({
      ok: false,
      error: 'expired',
    });
    expect(await standing(id)).toMatchObject({ passkeys: 2 });
  });

  it('lets one of two at once through', async () => {
    const { id, token, codes } = await lost();
    const [first, second] = [await made(token, codes[0]), await made(token, codes[1])];
    const results = await Promise.all([recover(token, first), recover(token, second)]);
    expect(results.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await standing(id)).toMatchObject({ passkeys: 2, emails: ['passkey-recovered'] });
  });

  it('lets a passkey or a password through when both come at once', async () => {
    const { id, email, token, codes } = await lost();
    const passkey = await made(token, codes[0]);
    const newPassword = 'a whole new password';
    const [added, changed] = await Promise.all([
      recover(token, passkey),
      setNewPassword(context, { token, password: newPassword, code: codes[1] }),
    ]);
    expect([added, changed]).toContainEqual({ ok: true });
    expect([added, changed]).toContainEqual({ ok: false, error: 'expired' });
    expect(await standing(id)).toEqual({
      passkeys: added.ok ? 2 : 1,
      sessions: 0,
      emails: [added.ok ? 'passkey-recovered' : 'password-changed'],
    });
    const signedIn = await signInWithPassword(
      context,
      { email, password: changed.ok ? newPassword : password },
      client,
    );
    expect(signedIn.ok).toBe(true);
  });

  it('refuses a link that is over 30 minutes old, also once the passkey is made', async () => {
    const { id, token, codes } = await lost();
    const passkey = await made(token, codes[0]);
    const { clock } = context;
    const [row] = await test.context.db
      .select({ expiresAt: verifications.expiresAt })
      .from(verifications)
      .where(and(eq(verifications.purpose, 'password-reset'), eq(verifications.value, id)));
    const late = Temporal.Instant.fromEpochMilliseconds(row?.expiresAt.getTime() ?? 0);
    context.clock = { now: () => late };
    try {
      expect(await recoversPasskey(context, token)).toBe(false);
      expect(await recover(token, passkey)).toEqual({ ok: false, error: 'expired' });
    } finally {
      context.clock = clock;
    }
    expect(await standing(id)).toEqual({ passkeys: 1, sessions: 1, emails: [] });
  });

  it('isn’t offered to an account without a passkey, or for a made-up link', async () => {
    const token = await linkFor(await signedIn());
    for (const other of [token, 'made-up', undefined]) {
      expect(await recoversPasskey(context, other)).toBe(false);
      expect(await recoveryPasskeyOptions(context, other, {})).toEqual({
        ok: false,
        error: 'expired',
      });
    }
    expect(await resetLink(context, token)).toMatchObject({ code: null });
  });

  it('refuses a passkey that didn’t verify the person, and keeps the link (§2, clarification)', async () => {
    const { id, token, codes } = await lost();
    const device = testAuthenticator();
    device.verifies = false;
    expect(await recover(token, await made(token, codes[0], device))).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await standing(id)).toMatchObject({ passkeys: 1, sessions: 1 });
    expect(await recover(token, await made(token, codes[1]))).toEqual({ ok: true });
  });

  it('takes only a passkey made for this link, once', async () => {
    const [one, other] = [await lost(), await lost()];
    const passkey = await made(other.token, other.codes[0]);
    expect(await recover(one.token, passkey)).toEqual({ ok: false, error: 'failed' });
    // It was used up by that.
    expect(await recover(other.token, passkey)).toEqual({ ok: false, error: 'failed' });
    expect(await recover(one.token, { ...passkey, input: { response: {} } as never })).toEqual({
      ok: false,
      error: 'failed',
    });
    for (const { id, token } of [one, other]) {
      expect(await standing(id)).toMatchObject({ passkeys: 1, sessions: 1 });
      expect(await recoversPasskey(context, token)).toBe(true);
    }
  });

  it('refuses a passkey made for an older link of the account', async () => {
    const person = await lost();
    const passkey = await made(person.token, person.codes[0]);
    const token = await linkFor(person);
    expect(await recover(person.token, passkey)).toEqual({ ok: false, error: 'expired' });
    expect(await recover(token, passkey)).toEqual({
      ok: false,
      error: 'failed',
    });
    expect(await standing(person.id)).toMatchObject({ passkeys: 1 });
  });

  it('refuses a challenge over five minutes old', async () => {
    const { id, token, codes } = await lost();
    const passkey = await made(token, codes[0]);
    await test.context.db
      .update(verifications)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(like(verifications.value, `recover-passkey ${id} %`));
    expect(await recover(token, passkey)).toEqual({ ok: false, error: 'failed' });
  });

  it('is for the link’s account, whoever is signed in on the device', async () => {
    const { id, token, codes } = await lost();
    const other = await signedIn();
    const { headers, ...passkey } = await made(token, codes[0]);
    headers.append('cookie', `${other.cookie.name}=${encodeURIComponent(other.cookie.value)}`);
    headers.set('cookie', (headers.get('cookie') ?? '').replaceAll(', ', '; '));
    expect(await recover(token, { ...passkey, headers })).toEqual({ ok: true });
    expect(await standing(id)).toMatchObject({ passkeys: 2, sessions: 0 });
    expect(await standing(other.id)).toMatchObject({ passkeys: 0, sessions: 1 });
  });

  it('ends a change of address under way (ADR-0028 §3)', async () => {
    const { id, token, codes } = await lost();
    await test.context.db.transaction((tx) =>
      startEmailChange(tx, context, { accountId: id, email: 'new@example.org', send: true }),
    );
    expect(await recover(token, await made(token, codes[0]))).toEqual({ ok: true });
    expect((await standing(id)).emails).toEqual(['passkey-recovered']);
    expect(
      await test.context.db
        .select()
        .from(verifications)
        .where(eq(verifications.purpose, 'email-change')),
    ).toEqual([]);
  });

  it('changes nothing if it fails after the passkey is written', async () => {
    const { id, token, codes } = await lost();
    const before = await standing(id);
    const passkey = await made(token, codes[0]);
    const failing = vi.spyOn(queue, 'send').mockRejectedValueOnce(new Error('No queue'));
    await expect(recover(token, passkey)).rejects.toThrow();
    failing.mockRestore();
    expect(await standing(id)).toEqual(before);
    expect(await recover(token, await made(token, codes[1]))).toEqual({ ok: true });
  });
});

describe('registering a new passkey with two-factor on (ADR-0010 §8)', () => {
  it('asks for a code first, and changes nothing without a right one', async () => {
    const { id, token, key } = await lostWithTwoFactor();
    const before = await standing(id);
    for (const [code, error] of [
      ['', 'needs-code'],
      ['not a code', 'incorrect-code'],
      [wrongCode(key), 'incorrect-code'],
      ['AAAA-AAAA-AAAA-AAAA', 'incorrect-code'],
    ] as const) {
      expect(await recoveryPasskeyOptions(context, token, { code })).toEqual({ ok: false, error });
    }
    expect(await standing(id)).toEqual(before);
    expect(await resetLink(context, token)).toMatchObject({ code: 'either' });
  });

  it('takes a code from the app, or a recovery code, once', async () => {
    const { id, token, key, recoveryCodes } = await lostWithTwoFactor();
    const [recoveryCode = ''] = recoveryCodes;
    const code = codeNow(key);
    await made(token, code);
    const passkey = await made(token, recoveryCode);
    for (const used of [code, recoveryCode]) {
      expect(await recoveryPasskeyOptions(context, token, { code: used })).toEqual({
        ok: false,
        error: 'incorrect-code',
      });
    }
    expect(await recover(token, passkey)).toEqual({ ok: true });
    expect(await standing(id)).toMatchObject({ passkeys: 2, sessions: 0 });
  });

  it('counts wrong codes with sign-in’s, and turns attempts away during a wait', async () => {
    const { token, key } = await lostWithTwoFactor();
    for (let i = 0; i < 6; i++)
      await recoveryPasskeyOptions(context, token, { code: wrongCode(key) });
    expect(await recoveryPasskeyOptions(context, token, { code: codeNow(key) })).toMatchObject({
      ok: false,
      error: 'wait',
    });
  });

  it('counts nothing and doesn’t use up the app’s code when it can’t be checked, for want of keys (ADR-0017 §7)', async () => {
    const { id, token, key, recoveryCodes } = await lostWithTwoFactor();
    const before = await standing(id);
    const auth = createAuth({ db: test.context.db, baseUrl: site, secret: test.secret });
    const keyless = { ...context, auth };
    const code = codeNow(key);
    for (let i = 0; i < 6; i++) {
      await expect(recoveryPasskeyOptions(keyless, token, { code })).rejects.toThrow('Secret');
    }
    // With the keys back, the same code still works, with no wait. A recovery code needs no keys.
    expect(await recoveryPasskeyOptions(context, token, { code })).toMatchObject({ ok: true });
    expect(await recoveryPasskeyOptions(keyless, token, { code: recoveryCodes[0] })).toMatchObject({
      ok: true,
    });
    expect(await standing(id)).toEqual(before);
  });
});

describe('registering a new passkey without two-factor (ADR-0037 §1)', () => {
  it('asks for a recovery code first, and changes nothing without a right one', async () => {
    const { id, token, codes } = await lost();
    const before = await standing(id);
    expect(await resetLink(context, token)).toMatchObject({ code: 'recovery' });
    for (const [code, error] of [
      ['', 'needs-code'],
      ['not a code', 'incorrect-code'],
      ['123456', 'incorrect-code'],
      ['AAAA-AAAA-AAAA-AAAA', 'incorrect-code'],
    ] as const) {
      expect(await recoveryPasskeyOptions(context, token, { code })).toEqual({ ok: false, error });
    }
    expect(await standing(id)).toEqual(before);
    expect(await recover(token, await made(token, codes[0]))).toEqual({ ok: true });
  });

  it('counts wrong codes with sign-in’s, and turns attempts away during a wait', async () => {
    const { token, codes } = await lost();
    for (let i = 0; i < 6; i++) {
      await recoveryPasskeyOptions(context, token, { code: 'AAAA-AAAA-AAAA-AAAA' });
    }
    expect(await recoveryPasskeyOptions(context, token, { code: codes[0] })).toMatchObject({
      ok: false,
      error: 'wait',
    });
  });

  it('asks for one for a new password too, which its last one gives ten new ones for', async () => {
    const { id, email, token, codes } = await lost();
    const input = { token, password: 'a whole new password' };
    expect(await setNewPassword(context, input)).toEqual({ ok: false, error: 'needs-code' });
    const code = await lastTestRecoveryCode(context, id, codes);
    const saved = await setNewPassword(context, { ...input, code });
    expect(saved).toMatchObject({ ok: true });
    expect(saved.ok && saved.recoveryCodes).toHaveLength(10);
    const signedIn = await signInWithPassword(context, { email, password: input.password }, client);
    expect(signedIn.ok).toBe(true);
  });
});
