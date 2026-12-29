import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import { currentSession, signInWithPassword, suspendAccount, type Session } from '@householdr/auth';
import {
  createTestAccount,
  hereAndElsewhere,
  onlyElsewhere,
  signedInBrowser,
  testPasswordFactor,
  testSignInContext,
  turnOnTestTwoFactor,
  startTestQueue,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { browserCookie } from '#lib/server/client.js';
import { actions, load } from './+page.server';

// The sign-in route maps the results of `auth` to a redirect or form errors (TEST-4), against a
// real database (TEST-11).

type Test = Awaited<ReturnType<typeof testSignInContext>>;
let test: Test;
const authContext = vi.hoisted(() => vi.fn());
vi.mock('#lib/server/auth.js', () => ({ authContext }));

let queue: JobQueue;
beforeAll(async () => {
  test = await testSignInContext();
  authContext.mockResolvedValue(test.context);
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const password = 'correct horse battery staple';
const anyBrowser = expect.stringMatching(/^[\w-]{43}$/) as string;
let next = 0;
const newAccount = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  return email;
};

/** Sends the form, with the flag on unless said otherwise, and returns what came of it. */
const submit = async (
  fields: Record<string, string>,
  flags = { 'sign-in': true },
  address = 'https://householdr.example.org/sign-in',
  session: Session | null = null,
) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const set = vi.fn();
  const event = {
    locals: { flags, session },
    request: new Request(address, { method: 'POST', body }),
    url: new URL(address),
    cookies: { get: () => undefined, set },
    getClientAddress: () => '192.0.2.1',
  } as unknown as Parameters<typeof actions.default>[0];
  try {
    return { returned: await actions.default(event), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

describe('the sign-in page (ADR-0010 §2)', () => {
  /** What else the page says: no children on this device (ADR-0010 §7, clarification). */
  const nothing = { children: [], childGone: false, accessibility: null };

  it('isn’t there while its flag is off (CODE-20)', async () => {
    const off = { 'sign-in': false };
    const url = new URL('https://householdr.example.org/sign-in');
    await expect(
      load({ locals: { flags: off }, url } as unknown as Parameters<typeof load>[0]),
    ).rejects.toMatchObject({ status: 404 });
    const { thrown } = await submit({ email: 'person@example.org', password }, off);
    expect(isHttpError(thrown, 404)).toBe(true);
  });

  it('says the password is changed when a reset sent it here (ADR-0010 §8)', async () => {
    const opened = (address: string) =>
      load({
        locals: { flags: { 'sign-in': true } },
        url: new URL(address),
      } as unknown as Parameters<typeof load>[0]);
    expect(await opened('https://householdr.example.org/sign-in?password=changed')).toEqual({
      ...nothing,
      passwordChanged: true,
      passkeyAdded: false,
      accountDeleted: false,
    });
    expect(await opened('https://householdr.example.org/sign-in')).toEqual({
      ...nothing,
      passwordChanged: false,
      passkeyAdded: false,
      accountDeleted: false,
    });
  });

  it('links to the instance’s accessibility statement, where it has one (ADR-0011 §9)', async () => {
    vi.stubEnv('ACCESSIBILITY_URL', 'https://householdr.example.org/accessibility');
    const url = new URL('https://householdr.example.org/sign-in');
    const event = { locals: { flags: { 'sign-in': true } }, url };
    expect(await load(event as unknown as Parameters<typeof load>[0])).toMatchObject({
      accessibility: 'https://householdr.example.org/accessibility',
    });
    vi.unstubAllEnvs();
  });

  it('says the passkey is added when a reset link’s sent it here (ADR-0010 §8)', async () => {
    expect(
      await load({
        locals: { flags: { 'sign-in': true } },
        url: new URL('https://householdr.example.org/sign-in?passkey=added'),
      } as unknown as Parameters<typeof load>[0]),
    ).toEqual({ ...nothing, passwordChanged: false, passkeyAdded: true, accountDeleted: false });
  });

  it('says the account is deleted when deleting it led here (ADR-0010 §10)', async () => {
    const url = new URL('https://householdr.example.org/sign-in?account=deleted');
    const event = { locals: { flags: { 'sign-in': true } }, url };
    expect(await load(event as unknown as Parameters<typeof load>[0])).toEqual({
      ...nothing,
      passwordChanged: false,
      passkeyAdded: false,
      accountDeleted: true,
    });
  });

  it('sets the session’s cookie and goes to the account’s households', async () => {
    const email = await newAccount();
    const { thrown, set } = await submit({ email, password });
    expect(isRedirect(thrown) && thrown).toMatchObject({ status: 303, location: '/' });
    // And the one its browser is recognised by (ADR-0010 §2, clarification).
    expect(set).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledWith(browserCookie.name, anyBrowser, browserCookie.options);
    expect(set).toHaveBeenCalledWith(
      '__Host-householdr.session_token',
      expect.any(String),
      expect.objectContaining({ path: '/', secure: true, httpOnly: true, sameSite: 'lax' }),
    );
  });

  it('ends the session this browser had, and no other (ADR-0010 §6)', async () => {
    const email = await newAccount();
    const again = (session: Session) => submit({ email, password }, undefined, undefined, session);
    const others = await signedInBrowser(test.context);
    const { thrown } = await again(others.session);
    expect(isRedirect(thrown) && thrown.location).toBe('/');
    expect(await others.left()).toEqual(onlyElsewhere);
    // The same account's ends too, but push stays on for it (ADR-0014 §7, clarification).
    const own = await signedInBrowser(test.context, { email, password });
    await again(own.session);
    expect(await own.left()).toEqual({ signedIn: ['elsewhere'], pushed: ['here', 'elsewhere'] });
  });

  it('ends nothing when signing in fails', async () => {
    const email = await newAccount();
    const browser = await signedInBrowser(test.context, { email, password });
    const wrong = { email, password: 'not the password' };
    await submit(wrong, undefined, undefined, browser.session);
    expect(await browser.left()).toEqual(hereAndElsewhere);
  });

  it('goes back to the invitation it came from, and nowhere else (ADR-0010 §5)', async () => {
    const email = await newAccount();
    const at = (next: string) =>
      submit({ email, password }, undefined, `https://householdr.example.org/sign-in?next=${next}`);
    const back = await at('invitation');
    expect(isRedirect(back.thrown) && back.thrown).toMatchObject({ location: '/invitation' });
    for (const next of ['https://example.com', '//example.com', '/health']) {
      const elsewhere = await at(encodeURIComponent(next));
      expect(isRedirect(elsewhere.thrown) && elsewhere.thrown).toMatchObject({ location: '/' });
    }
  });

  it('keeps the e-mail address but not the password when signing in fails (UI-10)', async () => {
    const email = await newAccount();
    const { returned, set } = await submit({ email, password: 'not the password' });
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 400,
      data: { step: 'password', email, error: 'incorrect' },
    });
    expect(JSON.stringify(returned)).not.toContain('not the password');
    expect(set).not.toHaveBeenCalled();
  });

  it('goes to the page that says the account is suspended, signing nobody in (ADR-0018 §8)', async () => {
    const email = await newAccount();
    const suspending = { email, reason: 'taken-over', caseNumber: '1' };
    await suspendAccount(test.context, suspending, { preview: false });
    const { thrown, set } = await submit({ email, password });
    expect(isRedirect(thrown) && thrown).toMatchObject({ status: 303, location: '/suspended' });
    expect(set).not.toHaveBeenCalled();
  });

  it('says in whole seconds how long to wait', async () => {
    const email = await newAccount();
    for (let i = 0; i < 6; i++) await submit({ email, password: 'wrong' });
    test.context.clock.advance({ milliseconds: 300 });
    const { returned } = await submit({ email, password });
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 429,
      data: { step: 'password', email, error: 'wait', seconds: 1 },
    });
  });
});

describe('the steps of the sign-in page (ADR-0048)', () => {
  it('asks for the password next, the same with and without an account', async () => {
    authContext.mockClear();
    for (const email of [await newAccount(), 'nobody@example.org']) {
      const { returned, set } = await submit({ email });
      expect(returned).toEqual({ step: 'password', email });
      expect(set).not.toHaveBeenCalled();
    }
    // Nothing is looked up, so the time it takes says nothing either (ADR-0010 §2).
    expect(authContext).not.toHaveBeenCalled();
  });

  it('goes back to the e-mail address, with the one typed', async () => {
    const { returned } = await submit({ email: 'robin@example.org', change: '' });
    expect(returned).toEqual({ step: 'email', email: 'robin@example.org' });
  });

  it('stays at the e-mail address without one', async () => {
    expect((await submit({ email: ' ' })).returned).toEqual({ step: 'email', email: ' ' });
    expect((await submit({})).returned).toEqual({ step: 'email', email: '' });
  });
});

describe('the sign-in page with two-factor on (ADR-0010 §2)', () => {
  it('starts no session after the password, and asks for a code next', async () => {
    const email = await newAccount();
    const client = { address: '192.0.2.1', userAgent: null };
    const signedIn = await signInWithPassword(test.context, { email, password }, client);
    if (!signedIn.ok) throw new Error(signedIn.error);
    const [cookie] = signedIn.cookies;
    if (!cookie) throw new Error('No cookie');
    const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
    const { session } = await currentSession(test.context.auth, headers);
    if (!session) throw new Error('No session');
    const context = { ...test.context, queue, logger: recordingLogger() };
    await turnOnTestTwoFactor(context, session, cookie, testPasswordFactor(password));

    const browser = await signedInBrowser(test.context);
    const { thrown, set } = await submit(
      { email, password },
      undefined,
      undefined,
      browser.session,
    );
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/sign-in/two-factor',
    });
    // The code step knows the way back too (ADR-0010 §5), and nothing else of the address.
    for (const [next, location] of [
      ['invitation', '/sign-in/two-factor?next=invitation'],
      ['https://example.com', '/sign-in/two-factor'],
    ] as const) {
      const from = `https://householdr.example.org/sign-in?${String(new URLSearchParams({ next }))}`;
      const asked = await submit({ email, password }, undefined, from);
      expect(isRedirect(asked.thrown) && asked.thrown.location).toBe(location);
    }
    expect(set).toHaveBeenCalledWith(
      '__Host-householdr.two_factor',
      expect.stringMatching(/.+/),
      expect.objectContaining({ path: '/', secure: true, httpOnly: true, maxAge: 600 }),
    );
    // The session this browser had stands, with its cookie, until the code is right.
    expect((set.mock.calls as [string][]).map(([name]) => name)).not.toContain(
      '__Host-householdr.session_token',
    );
    expect(await browser.left()).toEqual(hereAndElsewhere);
  });
});
