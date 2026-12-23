import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  signInWithPassword,
  type Cookie,
  type PasskeysContext,
} from '@householdr/auth';
import {
  addTestPasskey,
  createTestAccount,
  testPasswordFactor,
  testSignInContext,
  type TestAuthenticator,
  startTestQueue,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST } from './+server';

// The endpoint that starts confirming a change with a passkey (ADR-0028 §3) maps the result of
// `auth` to JSON and the challenge's cookie (TEST-4), against a real database (TEST-11).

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

const site = 'https://householdr.example.org';
const path = '/security/factor';
const password = 'correct horse battery staple';
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefox };
const on = { 'sign-in': true };
let next = 0;

type Options = Parameters<TestAuthenticator['authenticate']>[0];

/** A new account, signed in, with a passkey on a test authenticator. */
const withPasskey = async () => {
  const email = `person-${String(++next)}@example.org`;
  await createTestAccount(test.context.auth, { email, password });
  const signedIn = await signInWithPassword(test.context, { email, password }, client);
  if (!signedIn.ok) throw new Error(`Not signed in: ${signedIn.error}`);
  const [cookie] = signedIn.cookies;
  if (!cookie) throw new Error('No cookie');
  const header = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
  const { session } = await currentSession(test.context.auth, header);
  if (!session) throw new Error('No session');
  const factor = testPasswordFactor(password);
  expect(await addTestPasskey(context, session, cookie, client, factor)).toEqual({ ok: true });
  return { session, cookie };
};

/** Calls the endpoint for `person` with `body`, and returns what came of it. */
const call = async (
  person: { session: App.Locals['session']; cookie: Cookie },
  {
    body = {},
    flags = on,
    origin = site,
  }: { body?: unknown; flags?: Partial<App.Locals['flags']>; origin?: string } = {},
) => {
  const set = vi.fn();
  const headers = new Headers({
    origin,
    'user-agent': firefox,
    'content-type': 'application/json',
    cookie: `${person.cookie.name}=${encodeURIComponent(person.cookie.value)}`,
  });
  const event = {
    locals: { flags, session: person.session },
    request: new Request(`${site}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    url: new URL(`${site}${path}`),
    cookies: { set },
  };
  try {
    // A stand-in for SvelteKit's event, with what the endpoint reads.
    return { response: await POST(event as never), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

describe('the challenge for confirming a change with a passkey (ADR-0028 §3)', () => {
  it('asks only for the account’s own passkeys, and keeps the challenge in a cookie', async () => {
    const person = await withPasskey();
    const { response, set } = await call(person, { body: { change: 'email' } });
    expect(response?.status).toBe(200);
    const options = (await response?.json()) as Options;
    expect(options.allowCredentials).toHaveLength(1);
    expect(options.challenge).toEqual(expect.any(String));
    expect(set).toHaveBeenCalledOnce();
  });

  it('gives none for a change that asks for no factor', async () => {
    const person = await withPasskey();
    const { response, set } = await call(person, { body: { change: 'sign-out' } });
    expect(response?.status).toBe(400);
    expect(await response?.json()).toEqual({ error: 'invalid' });
    expect(set).not.toHaveBeenCalled();
  });

  it('isn’t there while sign-in’s flag is off, and needs a session from this site', async () => {
    const person = await withPasskey();
    const off = await call(person, { body: { change: 'email' }, flags: { 'sign-in': false } });
    expect(isHttpError(off.thrown, 404)).toBe(true);
    const signedOut = await call({ ...person, session: null }, { body: { change: 'email' } });
    expect(isHttpError(signedOut.thrown, 401)).toBe(true);
    const elsewhere = await call(person, {
      body: { change: 'email' },
      origin: 'https://example.com',
    });
    expect(isHttpError(elsewhere.thrown, 403)).toBe(true);
  });
});
