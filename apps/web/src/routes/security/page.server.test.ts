import { type JobQueue } from '@householdr/application';
import { managedTestAccount, recordingLogger } from '@householdr/application/testing';
import {
  createAuth,
  currentSession,
  sessionCookie,
  signInWithPassword,
  type Cookie,
  type PasskeysContext,
} from '@householdr/auth';
import {
  addTestPasskey,
  createTestAccount,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  testAuthenticator,
  testPasskeyFactor,
  testPasswordFactor,
  testSessionOf,
  testSignInContext,
  totpCode,
  turnOnTestTwoFactor,
  startTestQueue,
  giveTestCalendar,
} from '@householdr/auth/testing';
import { createHousehold } from '@householdr/application';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newAccessKeys } from '#lib/server/access-keys.js';
import { actions, load } from './+page.server';

// The security page maps the results of `auth` to its devices, a redirect or a status (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
let context: PasskeysContext;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context) }));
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
/** The current password as the forms send it, to confirm a change (ADR-0028 §3). */
const factor = { 'factor-password': password };
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
let next = 0;

/** A new account, signed in on `devices` devices; returns the last one's session. */
const signedIn = async (devices = 1) => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  let cookies: Cookie[] = [];
  for (let i = 0; i < devices; i++) {
    const result = await signInWithPassword(
      test.context,
      { email, password },
      { address: '192.0.2.1', userAgent: firefox },
    );
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    cookies = result.cookies;
  }
  const header = cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: header.join('; ') }),
  );
  if (!session) throw new Error('No session');
  return session;
};

const on = {
  'sign-in': true,
  'password-reset': false,
  onboarding: false,
  passkeys: false,
  'two-factor': false,
  walkthrough: false,
  'children-accounts': false,
  'child-approval': false,
  'live-updates': true,
  'offline-tasks': false,
  'calendar-address': false,
  'access-keys': false,
  'allow-assistants': false,
  'choose-language': false,
  french: false,
  'task-list-import': false,
  insights: false,
  'operator-figures': false,
  'push-notifications': true,
  'morning-email': true,
  reminders: true,
};
type Locals = App.Locals;
const loadFor = (locals: Partial<Locals>, address = 'https://householdr.example.org/security') =>
  load({
    locals: { flags: on, session: null, ...locals },
    url: new URL(address),
    cookies: { get: () => undefined },
  } as unknown as Parameters<typeof load>[0]);

/**
 * Sends one of the page's forms, with `flags` on and the request's `headers`, and returns what came
 * of it.
 */
const submit = async (
  action: keyof typeof actions,
  session: Locals['session'],
  fields: Record<string, string> = {},
  flags: Locals['flags'] = on,
  headers = new Headers(),
  address = 'https://householdr.example.org/security',
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const set = vi.fn();
  headers.set('user-agent', firefox);
  const event = {
    locals: { flags, session },
    url: new URL(address),
    request: new Request(address, {
      method: 'POST',
      body,
      headers,
    }),
    cookies: { set },
    getClientAddress: () => '192.0.2.1',
  } as unknown as Parameters<(typeof actions)[typeof action]>[0];
  try {
    return { returned: await actions[action](event), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

const devicesOf = async (session: Locals['session']) => (await loadFor({ session })).devices;

describe('the security page’s devices (ADR-0010 §6)', () => {
  it('isn’t there while sign-in’s flag is off, and needs a session', async () => {
    const thrown = await loadFor({
      flags: { ...on, 'sign-in': false },
    }).catch((e: unknown) => e);
    expect(isHttpError(thrown, 404)).toBe(true);
    const signedOut = await loadFor({}).catch((e: unknown) => e);
    expect(isRedirect(signedOut) && signedOut.location).toBe('/sign-in');
  });

  it('lists the account’s devices, with whole days since each was used', async () => {
    const session = await signedIn(2);
    expect(await devicesOf(session)).toEqual([
      {
        id: session.id,
        browser: 'Firefox',
        system: 'Linux',
        current: true,
        daysSinceUse: expect.any(Number) as number,
      },
      expect.objectContaining({ current: false }),
    ]);
  });

  it('signs another device out, and says so', async () => {
    const session = await signedIn(2);
    const [, other] = await devicesOf(session);
    const { returned } = await submit('signOutDevice', session, { session: other?.id ?? '' });
    expect(returned).toEqual({ done: 'signed-out' });
    expect(await devicesOf(session)).toHaveLength(1);
    const again = await submit('signOutDevice', session, { session: other?.id ?? '' });
    expect(isActionFailure(again.returned) && again.returned).toMatchObject({
      status: 404,
      data: { done: 'not-found' },
    });
  });

  it('signs every other device out', async () => {
    const session = await signedIn(3);
    expect((await submit('signOutOthers', session)).returned).toEqual({
      done: 'signed-out-others',
    });
    expect(await devicesOf(session)).toMatchObject([{ id: session.id }]);
  });

  it('offers to sign the others out while a calendar has an address, also without other devices (ADR-0041 §2)', async () => {
    const session = await signedIn(2);
    const flags = { ...on, 'calendar-address': true };
    const hasCalendar = async (locals = { flags, session }) => (await loadFor(locals)).hasCalendar;
    expect(await hasCalendar()).toBe(false);
    const works = await giveTestCalendar(test.context.db, session.accountId);
    const [, other] = await devicesOf(session);
    await submit('signOutDevice', session, { session: other?.id ?? '' });
    expect(await devicesOf(session)).toHaveLength(1);
    expect([await works(), await hasCalendar()]).toEqual([true, true]);
    expect(await hasCalendar({ flags: on, session })).toBe(false);
    await submit('signOutOthers', session, {}, flags);
    expect([await works(), await hasCalendar()]).toEqual([false, false]);
  });

  it('signs this device out, clears its cookie and goes to the sign-in page', async () => {
    const session = await signedIn(2);
    const [, other] = await devicesOf(session);
    const { thrown, set } = await submit('signOut', session);
    expect(isRedirect(thrown) && thrown.location).toBe('/sign-in');
    expect(set).toHaveBeenCalledExactlyOnceWith(
      sessionCookie,
      '',
      expect.objectContaining({ maxAge: 0, path: '/' }),
    );
    // The account's other device lists only itself now.
    const id = other?.id ?? '';
    const left = await devicesOf({ ...session, id });
    expect(left.map((device) => device.id)).toEqual([id]);
  });
});

describe('the security page’s confirm step (ADR-0010 §6, ADR-0028 §3)', () => {
  /** Makes the session's sign-in older than 10 minutes, by the context's clock. */
  const signedInLongAgo = async (sessionId: string) => {
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      sessionId,
    ]);
  };
  const forMember = 'https://householdr.example.org/security?confirm=remove-member';

  it('is there for removing a member, saying so, while the sign-in is old', async () => {
    const session = await signedIn();
    expect(await loadFor({ session }, forMember)).toMatchObject({
      confirming: false,
      confirmFor: 'remove-member',
    });
    await signedInLongAgo(session.id);
    expect(await loadFor({ session }, forMember)).toMatchObject({
      confirming: true,
      confirmFor: 'remove-member',
    });
  });

  it('is there for deleting a profile too, and says what it confirmed for', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const forProfile = 'https://householdr.example.org/security?confirm=delete-profile';
    expect(await loadFor({ session }, forProfile)).toMatchObject({
      confirming: true,
      confirmFor: 'delete-profile',
    });
    const address = `${forProfile}&/confirm`;
    const { thrown } = await submit('confirm', session, { password }, on, new Headers(), address);
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/security?confirm=delete-profile&confirmed',
    });
  });

  it('keeps the way back to the page that asked for it, and to nowhere else', async () => {
    const asking = '/households/0b6f4c1e-9d0a-4e57-8f43-2f7c1a5b9d3e/step-down';
    for (const [next, kept] of [
      [asking, `&next=${asking}`],
      ['https://example.com', ''],
    ] as const) {
      const session = await signedIn();
      await signedInLongAgo(session.id);
      const address = `https://householdr.example.org/security?confirm=head-role&next=${next}&/confirm`;
      const { thrown } = await submit('confirm', session, { password }, on, new Headers(), address);
      expect(isRedirect(thrown) && thrown.location).toBe(
        `/security?confirm=head-role&confirmed${kept}`,
      );
    }
  });

  it('is there for a copy of the account’s data too, and says what it confirmed for', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const forExport = 'https://householdr.example.org/security?confirm=data-export';
    expect(await loadFor({ session }, forExport)).toMatchObject({
      confirming: true,
      confirmFor: 'data-export',
    });
    const address = `${forExport}&/confirm`;
    const { thrown } = await submit('confirm', session, { password }, on, new Headers(), address);
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/security?confirm=data-export&confirmed',
    });
  });

  it('is there for deleting the account too, and says what it confirmed for', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const forDeletion = 'https://householdr.example.org/security?confirm=delete-account';
    expect(await loadFor({ session }, forDeletion)).toMatchObject({
      confirming: true,
      confirmFor: 'delete-account',
    });
    const address = `${forDeletion}&/confirm`;
    const { thrown } = await submit('confirm', session, { password }, on, new Headers(), address);
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/security?confirm=delete-account&confirmed',
    });
  });

  it('isn’t there for anything else that needs it no more (ADR-0028 §3)', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    expect(await loadFor({ session })).toMatchObject({
      confirming: false,
      confirmFor: null,
    });
    const other = 'https://householdr.example.org/security?confirm=delete-everything';
    expect(await loadFor({ session }, other)).toMatchObject({
      confirming: false,
      confirmFor: null,
    });
  });

  it('isn’t there to add a way of signing in, which asks for a factor (ADR-0028 §3)', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const flags = { ...on, 'two-factor': true, passkeys: true };
    expect(await loadFor({ session, flags })).toMatchObject({
      confirming: false,
      confirmFor: null,
    });
  });

  it('goes back saying what it confirmed for, if a page asked for it', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const confirmAt = (address: string) =>
      submit('confirm', session, { password }, on, new Headers(), address);
    const member = await confirmAt(`${forMember}&/confirm`);
    expect(isRedirect(member.thrown) && member.thrown).toMatchObject({
      status: 303,
      location: '/security?confirm=remove-member&confirmed',
    });
    const other = await confirmAt(
      'https://householdr.example.org/security?confirm=delete-everything&/confirm',
    );
    expect(isRedirect(other.thrown) && other.thrown).toMatchObject({
      status: 303,
      location: '/security?confirmed',
    });
  });

  it('confirms it’s you with only sign-in on', async () => {
    const session = await signedIn();
    await signedInLongAgo(session.id);
    const { thrown } = await submit('confirm', session, { password });
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/security?confirmed',
    });
    const signedOut = await submit('confirm', null, { password });
    expect(isHttpError(signedOut.thrown, 401)).toBe(true);
    const off = await submit('confirm', session, { password }, { ...on, 'sign-in': false });
    expect(isHttpError(off.thrown, 404)).toBe(true);
  });
});

describe('the security page’s passkeys (ADR-0010 §2, §6)', () => {
  const withPasskeys = { ...on, passkeys: true };
  const client = { address: '192.0.2.1', userAgent: firefox };

  /** A new account signed in on one device: its session and the cookie that carries it. */
  const signedInHere = async () => {
    const email = `person-${String(++next)}@example.org`;
    await createTestAccount(test.context.auth, { email, password });
    const result = await signInWithPassword(test.context, { email, password }, client);
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    const [cookie] = result.cookies;
    if (!cookie) throw new Error('No cookie');
    const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
    const { session } = await currentSession(test.context.auth, headers);
    if (!session) throw new Error('No session');
    return { session, cookie };
  };

  /** Makes the session's sign-in older than 10 minutes, by the context's clock. */
  const signedInLongAgo = async (sessionId: string) => {
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      sessionId,
    ]);
  };

  it('aren’t there while their flag is off (CODE-20)', async () => {
    const { session } = await signedInHere();
    expect((await loadFor({ session })).passkeys).toBeNull();
    const { thrown } = await submit('removePasskey', session, { passkey: crypto.randomUUID() });
    expect(isHttpError(thrown, 404)).toBe(true);
  });

  /** One of ten new recovery codes of the session's account. */
  const codeOf = async ({ accountId }: { accountId: string }) =>
    (await giveTestRecoveryCodes(context, accountId))[0] ?? '';

  it('lists the passkeys, named after their device, while changes are open', async () => {
    const { session, cookie } = await signedInHere();
    expect(
      await addTestPasskey(context, session, cookie, client, testPasswordFactor(password)),
    ).toEqual({ ok: true });
    const loaded = await loadFor({ session, flags: withPasskeys });
    expect(loaded.passkeys).toEqual([
      {
        id: expect.any(String) as string,
        browser: 'Firefox',
        system: 'Linux',
        daysSinceAdded: expect.any(Number) as number,
      },
    ]);
    expect(loaded.changeable).toBe(true);
  });

  it('asks for a factor to remove a passkey, then removes it, and says so (ADR-0028 §3)', async () => {
    const { session, cookie } = await signedInHere();
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    const passkeys = (await loadFor({ session, flags: withPasskeys })).passkeys;
    const id = passkeys?.[0]?.id ?? '';
    const asked = await submit('removePasskey', session, { passkey: id }, withPasskeys);
    expect(isActionFailure(asked.returned) && [asked.returned.status, asked.returned.data]).toEqual(
      [400, { change: 'remove-passkey', factor: 'factor', passkey: id }],
    );
    const wrong = {
      passkey: id,
      'factor-password': 'not the password',
      'factor-code': await codeOf(session),
    };
    const refused = await submit('removePasskey', session, wrong, withPasskeys);
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { change: 'remove-passkey', factor: 'incorrect', passkey: id },
    });
    // The password never comes back into the page (ADR-0011 §6, clarification).
    expect(JSON.stringify(refused.returned)).not.toContain('not the password');
    expect((await loadFor({ session, flags: withPasskeys })).passkeys).toHaveLength(1);

    // The password needs a recovery code too, as the account has a passkey (ADR-0037 §1).
    const withPassword = { passkey: id, ...factor };
    const coded = await submit('removePasskey', session, withPassword, withPasskeys);
    expect(isActionFailure(coded.returned) && coded.returned).toMatchObject({
      status: 403,
      data: { change: 'remove-passkey', factor: 'incorrect-code' },
    });
    const both = { ...withPassword, 'factor-code': await codeOf(session) };
    const removed = await submit('removePasskey', session, both, withPasskeys);
    expect(removed.returned).toEqual({ done: 'passkey-removed' });
    const again = await submit('removePasskey', session, { passkey: id, ...factor }, withPasskeys);
    expect(isActionFailure(again.returned) && again.returned).toMatchObject({
      status: 404,
      data: { done: 'passkey-not-found' },
    });
  });

  it('removes a passkey with one of the account’s passkeys as the factor (ADR-0028 §3)', async () => {
    const { session, cookie } = await signedInHere();
    const authenticator = testAuthenticator();
    await addTestPasskey(
      context,
      session,
      cookie,
      client,
      testPasswordFactor(password),
      authenticator,
    );
    const withCode = testPasswordFactor(password, await codeOf(session));
    await addTestPasskey(context, session, cookie, client, withCode);
    const loaded = await loadFor({ session, flags: withPasskeys });
    expect(loaded.factor).toEqual({ password: true, code: 'recovery', passkey: true });
    const id = loaded.passkeys?.[1]?.id ?? '';
    const answer = await testPasskeyFactor(
      context,
      session,
      cookie,
      'remove-passkey',
      authenticator,
    );
    const fields = { passkey: id, 'factor-passkey': String(answer.passkey) };
    const removed = await submit('removePasskey', session, fields, withPasskeys, answer.headers);
    expect(removed.returned).toEqual({ done: 'passkey-removed' });
    // The answer is used up.
    const again = await submit('removePasskey', session, fields, withPasskeys, answer.headers);
    expect(isActionFailure(again.returned) && again.returned).toMatchObject({
      status: 403,
      data: { change: 'remove-passkey', factor: 'passkey' },
    });
  });

  it('keeps a head’s last passkey without TOTP, with the reason (ADR-0010 §3)', async () => {
    const { session, cookie } = await signedInHere();
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    const created = await createHousehold(
      {
        db: test.context.db,
        actor: { account: session.accountId, twoFactor: true },
        account: { id: session.accountId, managed: false, guardians: [] },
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
    const id = (await loadFor({ session, flags: withPasskeys })).passkeys?.[0]?.id ?? '';
    const refused = await submit(
      'removePasskey',
      session,
      { passkey: id, ...factor, 'factor-code': await codeOf(session) },
      withPasskeys,
    );
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { passkeys: 'head' },
    });
    expect((await loadFor({ session, flags: withPasskeys })).passkeys).toHaveLength(1);
  });

  it('asks for a factor to add one, however old the sign-in (ADR-0028 §3)', async () => {
    const { session, cookie } = await signedInHere();
    const none = await submit('addPasskey', session, {}, withPasskeys);
    expect(isActionFailure(none.returned) && none.returned).toMatchObject({
      status: 400,
      data: { change: 'add-passkey', factor: 'factor' },
    });
    const refused = await submit(
      'addPasskey',
      session,
      { 'factor-password': 'not the password' },
      withPasskeys,
    );
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { change: 'add-passkey', factor: 'incorrect' },
    });
    // The password never comes back into the page (ADR-0011 §6, clarification).
    expect(JSON.stringify(refused.returned)).not.toContain('not the password');
    await signedInLongAgo(session.id);
    const confirmed = await submit(
      'addPasskey',
      session,
      { 'factor-password': password },
      withPasskeys,
    );
    expect(confirmed.returned).toEqual({ adding: true });
    // Kept to this browser, by a cookie of its own (ADR-0017 §4).
    expect(confirmed.set).toHaveBeenCalledExactlyOnceWith(
      '__Host-householdr.adding-passkey',
      expect.stringMatching(/^[\w-]{43}$/),
      { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 },
    );
    await addTestPasskey(context, session, cookie, client, testPasswordFactor(password));
    const loaded = await loadFor({ session, flags: withPasskeys });
    expect(loaded).toMatchObject({ changeable: false, confirming: false, confirmFor: null });
    // Removing one asks for a factor instead, however old the sign-in (ADR-0028 §3).
    const id = loaded.passkeys?.[0]?.id ?? '';
    const removed = await submit(
      'removePasskey',
      session,
      { passkey: id, ...factor, 'factor-code': await codeOf(session) },
      withPasskeys,
    );
    expect(removed.returned).toEqual({ done: 'passkey-removed' });

    const wrong = await submit('confirm', session, { password: 'not the password' }, withPasskeys);
    expect(isActionFailure(wrong.returned) && wrong.returned).toMatchObject({
      status: 400,
      data: { confirm: 'incorrect' },
    });
    // The password never comes back into the page (ADR-0011 §6, clarification).
    expect(JSON.stringify(wrong.returned)).not.toContain('not the password');

    const { thrown, set } = await submit('confirm', session, { password }, withPasskeys);
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/security?confirmed',
    });
    expect(set).toHaveBeenCalledExactlyOnceWith(
      sessionCookie,
      expect.any(String),
      expect.objectContaining({ path: '/', secure: true, httpOnly: true }),
    );
  });

  it('says it’s confirmed only while changes are open', async () => {
    const { session } = await signedInHere();
    const after = 'https://householdr.example.org/security?confirmed';
    expect((await loadFor({ session, flags: withPasskeys }, after)).confirmed).toBe(true);
    expect((await loadFor({ session, flags: withPasskeys })).confirmed).toBe(false);
  });
});

describe('the security page’s two-factor (ADR-0010 §2, §3, §6)', () => {
  const withTwoFactor = { ...on, 'two-factor': true };
  const client = { address: '192.0.2.1', userAgent: firefox };

  /** A new account signed in on one device: its session, the cookie that carries it, its address. */
  const signedInHere = async () => {
    const email = `person-${String(++next)}@example.org`;
    await createTestAccount(test.context.auth, { email, password });
    const result = await signInWithPassword(test.context, { email, password }, client);
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    const [cookie] = result.cookies;
    if (!cookie) throw new Error('No cookie');
    const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
    const { session } = await currentSession(test.context.auth, headers);
    if (!session) throw new Error('No session');
    return { session, cookie, email };
  };

  /** Makes the session's sign-in older than 10 minutes, by the context's clock. */
  const signedInLongAgo = async (sessionId: string) => {
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      sessionId,
    ]);
  };

  /**
   * Sends one of the page's forms from the device that `cookie` signs in, with `flags` on, and
   * returns what came of it and the request's locals.
   */
  const send = async (
    action: keyof typeof actions,
    { session, cookie }: { session: Locals['session']; cookie: Cookie },
    fields: Record<string, string> = {},
    flags: Locals['flags'] = withTwoFactor,
  ) => {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const set = vi.fn();
    const locals = { flags, session };
    const address = 'https://householdr.example.org/security';
    const event = {
      locals,
      url: new URL(address),
      request: new Request(address, {
        method: 'POST',
        body,
        headers: {
          'user-agent': firefox,
          cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}`,
        },
      }),
      cookies: { set },
      getClientAddress: () => '192.0.2.1',
    } as unknown as Parameters<(typeof actions)[typeof action]>[0];
    try {
      return { returned: await actions[action](event), set, locals };
    } catch (thrown) {
      return { thrown, set, locals };
    }
  };

  it('isn’t there while its flag is off, and the page is as before (CODE-20)', async () => {
    const person = await signedInHere();
    const loaded = await loadFor({ session: person.session });
    expect(loaded.twoFactor).toBeNull();
    expect(loaded.twoFactorOffered).toBe(false);
    expect(loaded.confirmWithCode).toBe(false);
    for (const action of ['startTwoFactor', 'finishTwoFactor', 'turnOffTwoFactor'] as const) {
      const { thrown } = await send(action, person, { code: '123456' }, on);
      expect([action, isHttpError(thrown, 404)]).toEqual([action, true]);
    }
  });

  /** What came of `run` on an instance whose operator set no TOTP keys (ADR-0017 §7). */
  const withoutKeys = async <T>(run: () => Promise<T>) => {
    const { auth } = context;
    context.auth = createAuth({
      db: test.context.db,
      baseUrl: 'https://householdr.example.org',
      secret: test.secret,
    });
    try {
      return await run();
    } finally {
      context.auth = auth;
    }
  };

  it('isn’t there without TOTP keys, for an account that has it off', async () => {
    const person = await signedInHere();
    const locals = { session: person.session, flags: withTwoFactor };
    expect((await loadFor(locals)).twoFactorOffered).toBe(true);
    const loaded = await withoutKeys(() => loadFor(locals));
    expect(loaded).toMatchObject({ twoFactor: null, factor: { password: true, code: null } });
    // So the page says beforehand what a password means for heads and guardians (ADR-0037 §1).
    expect(loaded.twoFactorOffered).toBe(false);
    for (const action of ['startTwoFactor', 'finishTwoFactor'] as const) {
      const { thrown } = await withoutKeys(() => send(action, person, factor));
      expect([action, isHttpError(thrown, 404)]).toEqual([action, true]);
    }
  });

  it('still shows without TOTP keys that it is on', async () => {
    const person = await signedInHere();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const locals = { session: on.session, flags: withTwoFactor };
    expect(await withoutKeys(() => loadFor(locals))).toMatchObject({
      twoFactor: { on: true },
      factor: { code: 'either' },
      confirmWithCode: true,
    });
  });

  it('turns it on with the app’s first code', async () => {
    const person = await signedInHere();
    expect((await loadFor({ session: person.session, flags: withTwoFactor })).twoFactor).toEqual({
      on: false,
    });
    const started = await send('startTwoFactor', person);
    const setup = (started.returned as { setup: { key: string; qr: { size: number } } }).setup;
    expect(started.returned).toEqual({
      twoFactor: 'setup',
      setup: {
        key: expect.stringMatching(/^[A-Z2-7]{52}$/) as string,
        qr: {
          size: expect.any(Number) as number,
          path: expect.stringMatching(/^(M\d+ \d+h1v1h-1z)+$/) as string,
        },
      },
    });

    const wrong = String((Number(totpCode(setup.key)) + 1) % 1_000_000).padStart(6, '0');
    const refused = await send('finishTwoFactor', person, {
      key: setup.key,
      code: wrong,
      ...factor,
    });
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 400,
      data: { twoFactor: 'incorrect', setup: { key: setup.key } },
    });
    // The code never comes back into the page (ADR-0011 §6, clarification).
    expect(JSON.stringify(refused.returned)).not.toContain(wrong);

    const finished = await send('finishTwoFactor', person, {
      key: setup.key,
      code: totpCode(setup.key),
      ...factor,
    });
    expect(finished.returned).toEqual({ twoFactor: 'on' });
    // A new session replaced this one, and the page loads with it.
    expect(finished.set).toHaveBeenCalledWith(
      sessionCookie,
      expect.any(String),
      expect.objectContaining({ httpOnly: true }),
    );
    expect(finished.locals.session?.id).not.toBe(person.session.id);
    const loaded = await loadFor({ session: finished.locals.session, flags: withTwoFactor });
    expect(loaded).toMatchObject({
      twoFactor: { on: true },
      changeable: true,
      confirmWithCode: true,
      devices: [{ id: finished.locals.session?.id, current: true, browser: 'Firefox' }],
    });
  });

  it('asks for a factor to turn it on, keeping the setup, however old the sign-in (ADR-0028 §3)', async () => {
    const person = await signedInHere();
    await signedInLongAgo(person.session.id);
    const started = await send('startTwoFactor', person);
    const { key } = (started.returned as { setup: { key: string } }).setup;
    const code = totpCode(key);
    const without = await send('finishTwoFactor', person, { key, code });
    expect(isActionFailure(without.returned) && without.returned).toMatchObject({
      status: 400,
      data: { change: 'two-factor-on', factor: 'factor', setup: { key } },
    });
    const wrong = { key, code, 'factor-password': 'not the password' };
    const refused = await send('finishTwoFactor', person, wrong);
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { change: 'two-factor-on', factor: 'incorrect', setup: { key } },
    });
    // Neither the password nor the code comes back into the page (ADR-0011 §6, clarification).
    const sentBack = JSON.stringify(isActionFailure(refused.returned) && refused.returned.data);
    expect(sentBack).not.toContain('not the password');
    expect(sentBack).not.toContain(`"${code}"`);
    const loaded = await loadFor({ session: person.session, flags: withTwoFactor });
    expect(loaded.twoFactor).toEqual({ on: false });
    const finished = await send('finishTwoFactor', person, { key, code, ...factor });
    expect(finished.returned).toMatchObject({ twoFactor: 'on' });
  });

  it('sends nothing of a setup back without its key, or once another was started (ADR-0028 §3)', async () => {
    const person = await signedInHere();
    const keyOf = async () =>
      ((await send('startTwoFactor', person)).returned as { setup: { key: string } }).setup.key;
    const before = await send('finishTwoFactor', person);
    const first = await keyOf();
    const none = await send('finishTwoFactor', person);
    // The same answer whether or not a setup waits.
    expect(none.returned).toEqual(before.returned);
    const second = await keyOf();
    const stale = { key: first, code: totpCode(first), ...factor };
    for (const { returned } of [none, await send('finishTwoFactor', person, stale)]) {
      expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
        409,
        { twoFactor: 'setup-gone' },
      ]);
    }
    const loaded = await loadFor({ session: person.session, flags: withTwoFactor });
    expect(loaded.twoFactor).toEqual({ on: false });
    expect(JSON.stringify(loaded)).not.toContain(second);
  });

  it('confirms it’s you with a code while it is on, once the sign-in is old', async () => {
    const fresh = await signedInHere();
    const on = await turnOnTestTwoFactor(
      context,
      fresh.session,
      fresh.cookie,
      testPasswordFactor(password),
    );
    await signedInLongAgo(on.session.id);
    const loaded = await loadFor({ session: on.session, flags: withTwoFactor });
    expect(loaded).toMatchObject({
      changeable: false,
      confirmWithCode: true,
      factor: { password: true, code: 'either', passkey: false },
    });
    const withoutCode = await send('confirm', on, { password });
    expect(isActionFailure(withoutCode.returned) && withoutCode.returned).toMatchObject({
      status: 400,
      data: { confirm: 'incorrect-code' },
    });
    const confirmed = await send('confirm', on, { password, code: totpCode(on.key) });
    expect(isRedirect(confirmed.thrown) && confirmed.thrown.location).toBe('/security?confirmed');
  });

  it('asks for the password and a code to make new recovery codes, or to turn it off (ADR-0028 §3)', async () => {
    const person = await signedInHere();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    await signedInLongAgo(on.session.id);
    for (const [action, change] of [
      ['newRecoveryCodes', 'recovery-codes'],
      ['turnOffTwoFactor', 'two-factor-off'],
    ] as const) {
      const asked = await send(action, on);
      expect(isActionFailure(asked.returned) && asked.returned).toMatchObject({
        status: 400,
        data: { change, factor: 'factor' },
      });
      const withoutCode = await send(action, on, factor);
      expect(isActionFailure(withoutCode.returned) && withoutCode.returned).toMatchObject({
        status: 403,
        data: { change, factor: 'incorrect-code' },
      });
    }
    const [first, second] = on.recoveryCodes;
    const codes = await send('newRecoveryCodes', on, { ...factor, 'factor-code': first ?? '' });
    const made = (codes.returned as { recoveryCodes: string[] }).recoveryCodes;
    expect(made).toHaveLength(10);
    expect(await loadFor({ session: on.session })).toMatchObject({ recoveryCodesLeft: 10 });
    // The new codes replace the old ones.
    const old = await send('turnOffTwoFactor', on, { ...factor, 'factor-code': second ?? '' });
    expect(isActionFailure(old.returned) && old.returned).toMatchObject({
      status: 403,
      data: { change: 'two-factor-off', factor: 'incorrect-code' },
    });
    const off = await send('turnOffTwoFactor', on, { ...factor, 'factor-code': made[0] ?? '' });
    expect(off.returned).toEqual({ twoFactor: 'off' });
    expect((await loadFor({ session: on.session, flags: withTwoFactor })).twoFactor).toEqual({
      on: false,
    });
    // They are every account's, also without two-factor (ADR-0030 §1).
    const again = await send('newRecoveryCodes', on, factor);
    const { recoveryCodes } = again.returned as { recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(10);
  });

  it('makes new recovery codes with the last, but no other change (ADR-0030 §1)', async () => {
    const person = await signedInHere();
    const on = await turnOnTestTwoFactor(
      context,
      person.session,
      person.cookie,
      testPasswordFactor(password),
    );
    const last = await lastTestRecoveryCode(context, on.session.accountId, on.recoveryCodes);
    const refused = await send('turnOffTwoFactor', on, { ...factor, 'factor-code': last });
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { change: 'two-factor-off', factor: 'last-code' },
    });
    const { returned } = await send('newRecoveryCodes', on, { ...factor, 'factor-code': last });
    expect((returned as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
  });

  it('refuses to turn it off for a head without a passkey, with the reason (ADR-0010 §3)', async () => {
    const person = await signedInHere();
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
    const code = { ...factor, 'factor-code': on.recoveryCodes[0] ?? '' };
    const refused = await send('turnOffTwoFactor', on, code);
    expect(isActionFailure(refused.returned) && refused.returned).toMatchObject({
      status: 403,
      data: { twoFactor: 'head' },
    });
    expect((await loadFor({ session: on.session, flags: withTwoFactor })).twoFactor).toEqual({
      on: true,
    });
  });
});

describe('the security page’s password (ADR-0010 §2, §6)', () => {
  const newPassword = 'a kettle of tea on a quiet morning';

  /** Makes the session's sign-in older than 10 minutes, by the context's clock. */
  const signedInLongAgo = async (sessionId: string) => {
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      sessionId,
    ]);
  };

  /** Whether `typed` signs in to the account of `session`. */
  const signsIn = async (session: NonNullable<Locals['session']>, typed: string) => {
    const [row] = (
      await test.context.db.$client.query<{ email: string }>(
        'select email from auth.accounts where id = $1',
        [session.accountId],
      )
    ).rows;
    if (!row) throw new Error('No account');
    const result = await signInWithPassword(
      test.context,
      { email: row.email, password: typed },
      { address: '192.0.2.1', userAgent: firefox },
    );
    return result.ok;
  };

  it('shows whether the account has a password', async () => {
    const session = await signedIn();
    const { set, address } = (await loadFor({ session })).password;
    expect(set).toBe(true);
    expect(address).toMatch(/^person-\d+@example\.org$/);
  });

  it('sets the new password, which then signs in', async () => {
    const session = await signedIn();
    const fields = { password: newPassword, ...factor };
    const { returned } = await submit('password', session, fields);
    expect(returned).toEqual({ password: 'saved' });
    expect(await signsIn(session, newPassword)).toBe(true);
  });

  it('gives the reason a password is refused', async () => {
    const session = await signedIn();
    const { returned } = await submit('password', session, { password: 'too short' });
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      400,
      { password: 'too-short' },
    ]);
    expect(await signsIn(session, password)).toBe(true);
  });

  it('asks for the current password, however recent the sign-in (ADR-0028 §3)', async () => {
    const session = await signedIn();
    const without = await submit('password', session, { password: newPassword });
    expect(isActionFailure(without.returned) && without.returned.data).toEqual({
      change: 'password',
      factor: 'factor',
    });
    const fields = { password: newPassword, 'factor-password': 'not the password' };
    const wrong = await submit('password', session, fields);
    expect(isActionFailure(wrong.returned) && [wrong.returned.status, wrong.returned.data]).toEqual(
      [403, { change: 'password', factor: 'incorrect' }],
    );
    // Neither password comes back into the page (ADR-0011 §6, clarification).
    expect(JSON.stringify(wrong.returned)).not.toMatch(/not the password|kettle/);
    expect(await signsIn(session, password)).toBe(true);

    await signedInLongAgo(session.id);
    const old = await submit('password', session, { password: newPassword, ...factor });
    expect(old.returned).toEqual({ password: 'saved' });
  });

  it('says how long to wait after too many wrong passwords (ADR-0017 §5)', async () => {
    const session = await signedIn();
    const fields = { password: newPassword, 'factor-password': 'not the password' };
    for (let i = 0; i < 6; i++) await submit('password', session, fields);
    const { returned } = await submit('password', session, fields);
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 429,
      data: { change: 'password', factor: 'wait', seconds: expect.any(Number) as number },
    });
  });

  it('refuses a request without a session', async () => {
    const { thrown } = await submit('password', null, { password: newPassword });
    expect(isHttpError(thrown) && thrown.status).toBe(401);
  });

  it('isn’t there while signing in is off (CODE-20)', async () => {
    const session = await signedIn();
    const off = { ...on, 'sign-in': false };
    const { thrown } = await submit('password', session, { password: newPassword }, off);
    expect(isHttpError(thrown) && thrown.status).toBe(404);
  });
});

describe('the security page’s e-mail address (ADR-0010 §1, §2, §6)', () => {
  /** Makes the session's sign-in 11 minutes old, no longer recent (ADR-0010 §6). */
  const signedInLongAgo = async (sessionId: string) => {
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      sessionId,
    ]);
  };

  /** The kinds and addresses of the account e-mails waiting for the session's account. */
  const waiting = async (session: NonNullable<Locals['session']>) =>
    (
      await test.context.db.$client.query<{ kind: string; email: string | null }>(
        'select kind, email from auth.account_emails where account_id = $1',
        [session.accountId],
      )
    ).rows;

  it('sends the new address a link, and says so as it would for any address', async () => {
    const session = await signedIn();
    const { returned } = await submit('email', session, {
      email: ' Someone.New@Example.org ',
      ...factor,
    });
    expect(returned).toEqual({ email: 'sent', to: 'someone.new@example.org' });
    expect(await waiting(session)).toEqual([
      { kind: 'email-change', email: 'someone.new@example.org' },
    ]);
  });

  it('gives the reason no link was sent, keeping what was typed', async () => {
    const session = await signedIn();
    const { returned } = await submit('email', session, { email: 'not an address' });
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      400,
      { email: 'invalid', typed: 'not an address' },
    ]);
  });

  it('says to try again later over the account’s limit, keeping what was typed (ADR-0017 §5)', async () => {
    const session = await signedIn();
    for (const n of ['1', '2', '3']) {
      const { returned } = await submit('email', session, {
        email: `new-${n}@example.org`,
        ...factor,
      });
      expect(returned).toMatchObject({ email: 'sent' });
    }
    const fields = { email: 'new-4@example.org', ...factor };
    const { returned } = await submit('email', session, fields);
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      429,
      { email: 'later', typed: 'new-4@example.org' },
    ]);
    // Each request took the place of the one before; the refused one of none.
    expect(await waiting(session)).toEqual([{ kind: 'email-change', email: 'new-3@example.org' }]);
  });

  it('asks for a factor, keeping what was typed, however recent the sign-in (ADR-0028 §3)', async () => {
    const session = await signedIn();
    const { returned } = await submit('email', session, { email: 'new@example.org' });
    expect(isActionFailure(returned) && [returned.status, returned.data]).toEqual([
      400,
      { change: 'email', factor: 'factor', typed: 'new@example.org' },
    ]);
    const fields = { email: 'new@example.org', 'factor-password': 'not the password' };
    const wrong = await submit('email', session, fields);
    expect(isActionFailure(wrong.returned) && wrong.returned.data).toEqual({
      change: 'email',
      factor: 'incorrect',
      typed: 'new@example.org',
    });
    expect(await waiting(session)).toEqual([]);

    await signedInLongAgo(session.id);
    const old = await submit('email', session, { email: 'new@example.org', ...factor });
    expect(old.returned).toEqual({ email: 'sent', to: 'new@example.org' });
  });

  it('refuses a request without a session', async () => {
    const { thrown } = await submit('email', null, { email: 'new@example.org' });
    expect(isHttpError(thrown) && thrown.status).toBe(401);
  });
});

describe('a child who takes over their account on the security page (ADR-0010 §7)', () => {
  const released = { ...on, 'children-accounts': true, 'password-reset': true };
  /** A child born on `birthDate`, signed in by an approval just now. */
  const child = async (birthDate = '2008-01-01') => {
    const id = await managedTestAccount(test.context.db, { birthDate });
    return (await testSessionOf(test.context.auth, id)).session;
  };
  const offered = async (session: Locals['session'], flags = released) =>
    (await loadFor({ session, flags })).takeOver;

  it('is offered from the consent age, while released (CODE-20)', async () => {
    const session = await child();
    expect(await offered(session)).toEqual({ by: 'child', approved: true });
    expect(await offered(session, { ...released, 'children-accounts': false })).toBeNull();
    expect(await offered(session, { ...released, 'password-reset': false })).toBeNull();
    expect(await offered(await child('2016-01-01'))).toBeNull();
    expect(await offered(await signedIn())).toBeNull();
  });

  it('is offered to someone who turned 18 as an adult’s', async () => {
    const session = await child();
    await test.context.db.$client.query(
      'update auth.accounts set birth_date = null where id = $1',
      [session.accountId],
    );
    expect(await offered(session)).toEqual({ by: 'adult', approved: true });
  });

  it('is told what signing out here takes, unlike someone with an account of their own', async () => {
    const said = async (session: Locals['session']) =>
      (await loadFor({ session, flags: released })).signingOut;
    const session = await child('2016-01-01');
    expect(await said(session)).toBe('child');
    await test.context.db.$client.query(
      'update auth.accounts set birth_date = null where id = $1',
      [session.accountId],
    );
    expect(await said(session)).toBe('adult');
    expect(await said(await signedIn())).toBeNull();
  });

  it('sends the link, or says why not', async () => {
    const session = await child();
    const send = async (email: string, flags = released) =>
      submit('takeOver', session, { email }, flags);
    expect((await send('mia@example.org')).returned).toEqual({
      takeOver: 'sent',
      to: 'mia@example.org',
    });
    const { returned } = await send('nowhere');
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 400,
      data: { takeOver: 'invalid', typed: 'nowhere' },
    });
    const refused = await send('mia@example.org', on);
    expect(isHttpError(refused.thrown, 403)).toBe(true);
  });

  it('says when it happens, and stops it without more, whatever the flags say (ADR-0043 §2)', async () => {
    const session = await child();
    await test.context.db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia-to-be@example.org', '2026-10-08T10:00:00Z')`,
      [session.accountId],
    );
    const page = await loadFor({ session, flags: released });
    expect(page).toMatchObject({
      becomesOwn: { day: '2026-10-15', state: 'open' },
      takeOver: null,
    });
    expect(JSON.stringify(page)).not.toContain('mia-to-be');
    expect(await loadFor({ session, flags: on })).toMatchObject({ becomesOwn: { state: 'open' } });
    const again = (await submit('takeOver', session, { email: 'other@example.org' }, released))
      .returned;
    expect(isActionFailure(again) && again.data).toMatchObject({ takeOver: 'open' });
    const stop = async () => (await submit('stopTakeOver', session, {}, on)).returned;
    expect(await stop()).toEqual({ takeOver: 'stopped' });
    expect(await stop()).toEqual({ takeOver: 'not-open' });
    expect(await loadFor({ session, flags: released })).toMatchObject({
      becomesOwn: null,
      takeOver: { by: 'child' },
    });
    // The app says so until they have seen it (§4).
    const unseen = () =>
      test.context.db.$client.query('select from auth.accounts where id = $1 and take_over_ended', [
        session.accountId,
      ]);
    expect((await unseen()).rowCount).toBe(1);
    await submit('sawTakeOverEnd', session, {}, on);
    expect((await unseen()).rowCount).toBe(0);
  });

  it('leads a guardian to where they see it, also while nothing is released (ADR-0043 §3)', async () => {
    const guardian = await signedIn();
    const session = await child();
    const { db } = test.context;
    await db.$client.query(
      'insert into auth.account_guardians (child_id, guardian_id) values ($1, $2)',
      [session.accountId, guardian.accountId],
    );
    const leads = async (flags: Record<string, boolean>) =>
      (await loadFor({ session: guardian, flags })).guards;
    expect(await leads(released)).toBe(true);
    expect(await leads(on)).toBe(false);
    await db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at)
       values ($1, 'mia-led@example.org', '2026-10-08T10:00:00Z')`,
      [session.accountId],
    );
    expect(await leads(on)).toBe(true);
  });

  it('says that it is being checked, and stops it only until that is done (ADR-0043 §2, §3)', async () => {
    const session = await child();
    const { db } = test.context;
    await db.$client.query(
      `insert into auth.take_overs (account_id, email, started_at, reported_at)
       values ($1, 'mia-checked@example.org', '2026-10-08T10:00:00Z', '2026-10-08T10:00:00Z')`,
      [session.accountId],
    );
    const shown = () => loadFor({ session, flags: released });
    expect(await shown()).toMatchObject({ becomesOwn: { state: 'checking' }, takeOver: null });
    await db.$client.query(
      'update auth.take_overs set approved_at = reported_at where account_id = $1',
      [session.accountId],
    );
    const approved = { becomesOwn: { day: '2026-10-15', state: 'approved' } };
    expect(await shown()).toMatchObject(approved);
    const { returned } = await submit('stopTakeOver', session, {}, released);
    expect(returned).toEqual({ takeOver: 'only-link' });
    expect(await shown()).toMatchObject(approved);
  });

  it('asks for a passkey once the approval is over 10 minutes old (ADR-0028 §3)', async () => {
    const session = await child();
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      session.id,
    ]);
    expect(await offered(session)).toEqual({ by: 'child', approved: false });
    const { returned } = await submit('takeOver', session, { email: 'mia@example.org' }, released);
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 400,
      data: { change: 'take-over', factor: 'factor', typed: 'mia@example.org' },
    });
  });
});

describe('the access keys for someone’s own tools (ADR-0025 §2)', () => {
  const flags = { ...on, 'access-keys': true };
  const screen = { name: 'Kitchen screen' };
  const keysOf = async (session: Locals['session']) => (await loadFor({ flags, session })).keys;

  it('makes one, shows its secret this once, lists it, and ends it', async () => {
    const session = await signedIn();
    expect(await keysOf(session)).toEqual({
      list: [],
      max: 5,
      allows: false,
      addresses: {
        assistant: 'https://householdr.example.org/mcp',
        tool: 'https://householdr.example.org/api/v1',
      },
    });
    const made = await submit('makeKey', session, { ...screen, mayMark: 'on' }, flags);
    expect(made.returned).toEqual({
      key: { secret: expect.stringMatching(/^[\w-]{43}$/) as string },
    });
    const keys = await keysOf(session);
    const day = expect.stringMatching(/^\d{4}-\d\d-\d\d$/) as string;
    const id = keys?.list[0]?.id ?? '';
    expect(keys?.list).toEqual([
      { id, ...screen, connection: false, mayMark: true, madeOn: day, until: day },
    ]);
    expect((await submit('endKey', session, { key: id }, flags)).returned).toEqual({
      key: { ended: true, connection: null },
    });
    expect((await keysOf(session))?.list).toEqual([]);
  });

  it('lists a connection with an assistant too, and ends it (ADR-0053 §1)', async () => {
    const session = await signedIn();
    await submit('makeKey', session, { name: 'Claude' }, flags);
    await test.context.db.$client.query(
      "update auth.access_keys set assistant = 'claude', secret_hash = null where account_id = $1",
      [session.accountId],
    );
    const [connection] = (await keysOf(session))?.list ?? [];
    expect(connection).toMatchObject({ name: 'Claude', connection: true });
    expect(await newAccessKeys({ flags, session } as Locals)).toMatchObject([{ connection: true }]);
    // Whose it is, it doesn't say to someone else.
    const end = { key: connection?.id ?? '' };
    const other = await submit('endKey', await signedIn(), end, flags);
    expect(other.returned).toEqual({ key: { ended: true, connection: null } });
    const ended = await submit('endKey', session, end, flags);
    expect(ended.returned).toEqual({ key: { ended: true, connection: 'Claude' } });
    expect((await keysOf(session))?.list).toEqual([]);
  });

  it('makes one that only reads, unless that is chosen', async () => {
    const session = await signedIn();
    await submit('makeKey', session, screen, flags);
    expect((await keysOf(session))?.list).toMatchObject([{ mayMark: false }]);
  });

  it('keeps what was typed when it has no name or a long one (UI-10)', async () => {
    const session = await signedIn();
    for (const name of [' ', 'x'.repeat(51)]) {
      const { returned } = await submit('makeKey', session, { name, mayMark: 'on' }, flags);
      expect(isActionFailure(returned) && returned).toMatchObject({
        status: 400,
        data: { key: { problem: 'invalid', name, mayMark: true } },
      });
    }
  });

  it('says so after several in an hour, and asks an old sign-in to confirm it’s them', async () => {
    const session = await signedIn();
    for (let time = 0; time < 3; time++) await submit('makeKey', session, screen, flags);
    const { returned } = await submit('makeKey', session, screen, flags);
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 429,
      data: { key: { problem: 'later' } },
    });
    const old = await signedIn();
    const at = new Date(context.clock.now().subtract({ minutes: 11 }).epochMilliseconds);
    await test.context.db.$client.query('update auth.sessions set created_at = $1 where id = $2', [
      at,
      old.id,
    ]);
    const { thrown } = await submit('makeKey', old, screen, flags);
    expect(isRedirect(thrown) && thrown.location).toBe('/security?confirm=access-key');
    expect((await keysOf(old))?.list).toEqual([]);
  });

  it('keeps that a device showed the notice of a new one, and refuses what names none', async () => {
    const session = await signedIn();
    await submit('makeKey', session, screen, flags);
    const unseen = () => newAccessKeys({ flags, session } as Locals);
    const [key] = await unseen();
    expect(key).toEqual({
      ...{ id: expect.any(String) as string, ...screen },
      ...{ connection: false, mayMark: false },
    });
    const wrong = await submit('seeKeys', session, { key: 'x' }, flags);
    expect(isHttpError(wrong.thrown, 400)).toBe(true);
    expect(await unseen()).toHaveLength(1);
    await submit('seeKeys', session, { key: key?.id ?? '' }, flags);
    expect(await unseen()).toEqual([]);
    expect((await keysOf(session))?.list).toHaveLength(1);
  });

  it('isn’t there while its flag is off (CODE-20)', async () => {
    const session = await signedIn();
    await submit('makeKey', session, screen, flags);
    expect((await loadFor({ session })).keys).toBeNull();
    expect(await newAccessKeys({ flags: on, session } as Locals)).toEqual([]);
    for (const action of ['makeKey', 'endKey', 'seeKeys'] as const) {
      expect(isHttpError((await submit(action, session)).thrown, 404), action).toBe(true);
    }
  });
});
