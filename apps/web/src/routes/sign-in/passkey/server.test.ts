import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  sessionCookie,
  signInWithPassword,
  type PasskeysContext,
  type Session,
  suspendAccount,
} from '@householdr/auth';
import {
  addTestPasskey,
  createTestAccount,
  hereAndElsewhere,
  onlyElsewhere,
  signedInBrowser,
  testAuthenticator,
  type TestAuthenticator,
  testPasswordFactor,
  testSignInContext,
  startTestQueue,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { browserCookie } from '#lib/server/client.js';
import { POST as verify } from './+server';
import { POST as start } from './options/+server';

// The endpoints of signing in with a passkey (ADR-0010 §2, ADR-0023 §2, clarification) map the
// results of `auth` to JSON and the session's cookie (TEST-4), against a real database (TEST-11).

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
const password = 'correct horse battery staple';
const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0';
const client = { address: '192.0.2.1', userAgent: firefox };
const on = {
  'sign-in': true,
  'password-reset': false,
  onboarding: false,
  passkeys: true,
  'two-factor': false,
};
let next = 0;

type Options = Parameters<TestAuthenticator['authenticate']>[0];
type Sent = { name: string; value: string };

/** A new account with a passkey on a test authenticator. */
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
  const authenticator = testAuthenticator();
  await addTestPasskey(
    context,
    session,
    cookie,
    client,
    testPasswordFactor(password),
    authenticator,
  );
  return { email, session, authenticator };
};

/** Calls `endpoint` from `origin` with `cookies` and `body`, and returns what came of it. */
const call = async (
  endpoint: typeof start | typeof verify,
  {
    origin = site,
    cookies = [] as Sent[],
    body = {},
    flags = on,
    session = null as Session | null,
  } = {},
) => {
  const set = vi.fn();
  const path = endpoint === start ? '/sign-in/passkey/options' : '/sign-in/passkey';
  const headers = new Headers({
    origin,
    'user-agent': firefox,
    'content-type': 'application/json',
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });
  const event = {
    locals: { flags, session },
    request: new Request(`${site}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }),
    url: new URL(`${site}${path}`),
    cookies: { get: () => undefined, set },
    getClientAddress: () => '198.51.100.7',
  };
  try {
    // A stand-in for SvelteKit's event, with what the endpoints read.
    return { response: await endpoint(event as never), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

/** The cookies an endpoint set, as the browser sends them back. */
const sent = (set: ReturnType<typeof vi.fn>): Sent[] =>
  (set.mock.calls as [string, string][]).map(([name, value]) => ({ name, value }));

describe('signing in with a passkey through the endpoints', () => {
  it('aren’t there while the passkeys flag is off (CODE-20)', async () => {
    for (const endpoint of [start, verify]) {
      const { thrown } = await call(endpoint, { flags: { ...on, passkeys: false } });
      expect(isHttpError(thrown, 404)).toBe(true);
    }
  });

  it('refuse a request from another site (ADR-0017 §4)', async () => {
    for (const endpoint of [start, verify]) {
      const { thrown } = await call(endpoint, { origin: 'https://elsewhere.example.org' });
      expect(isHttpError(thrown, 403)).toBe(true);
    }
  });

  it('give a challenge for any passkey, then sign in with the one that signed it', async () => {
    const person = await withPasskey();
    const started = await call(start);
    const options = (await started.response?.json()) as Options;
    expect(options).toMatchObject({ rpId: 'householdr.example.org' });
    expect(options.allowCredentials ?? []).toEqual([]);
    const response = person.authenticator.authenticate(options, site);
    const { response: finished, set } = await call(verify, {
      cookies: sent(started.set),
      body: { response },
    });
    expect(finished?.status).toBe(200);
    expect(await finished?.json()).toEqual({ ok: true });
    // Recorded as from where the request came (ADR-0012 §2).
    const { rows: records } = await test.context.db.$client.query(
      'select ip_address, browser from auth.security_records where account_id = $1',
      [person.session.accountId],
    );
    expect(records).toContainEqual({ ip_address: '198.51.100.7', browser: 'Firefox' });
    // The one its browser is recognised by too (ADR-0010 §2, clarification).
    expect(set).toHaveBeenCalledWith(browserCookie.name, expect.any(String), browserCookie.options);
    expect(set).toHaveBeenCalledWith(
      sessionCookie,
      expect.any(String),
      expect.objectContaining({ path: '/', secure: true, httpOnly: true, sameSite: 'lax' }),
    );
  });

  it('end the session this browser had once signed in, and no other (ADR-0010 §6)', async () => {
    const person = await withPasskey();
    const { session, left } = await signedInBrowser(test.context);
    const started = await call(start, { session });
    await call(verify, { session, body: { response: 'not a passkey' } });
    expect(await left()).toEqual(hereAndElsewhere);
    const options = (await started.response?.json()) as Options;
    const { response } = await call(verify, {
      ...{ session, cookies: sent(started.set) },
      body: { response: person.authenticator.authenticate(options, site) },
    });
    expect(response?.status).toBe(200);
    expect(await left()).toEqual(onlyElsewhere);
  });

  it('say that the account is suspended, and set no cookie (ADR-0018 §8)', async () => {
    const person = await withPasskey();
    const suspending = { email: person.email, reason: 'taken-over', caseNumber: '1' };
    await suspendAccount(test.context, suspending, { preview: false });
    const started = await call(start);
    const options = (await started.response?.json()) as Options;
    const { response, set } = await call(verify, {
      cookies: sent(started.set),
      body: { response: person.authenticator.authenticate(options, site) },
    });
    expect(response?.status).toBe(400);
    expect(await response?.json()).toEqual({ error: 'suspended' });
    expect(set).not.toHaveBeenCalled();
  });

  it('say when signing in didn’t work, and set no cookie', async () => {
    const { response, set } = await call(verify, { body: { response: 'not a passkey' } });
    expect(response?.status).toBe(400);
    expect(await response?.json()).toEqual({ error: 'failed' });
    expect(set).not.toHaveBeenCalled();
  });
});
