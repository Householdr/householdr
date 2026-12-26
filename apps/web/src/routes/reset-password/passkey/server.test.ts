import { type JobQueue } from '@householdr/application';
import { recordingLogger } from '@householdr/application/testing';
import {
  currentSession,
  prepareAccountEmail,
  requestPasswordReset,
  signInWithPassword,
} from '@householdr/auth';
import {
  addTestPasskey,
  createTestAccount,
  giveTestRecoveryCodes,
  lastTestRecoveryCode,
  startTestQueue,
  testAuthenticator,
  testPasswordFactor,
  testSignInContext,
  turnOnTestTwoFactor,
  type TestAuthenticator,
} from '@householdr/auth/testing';
import { isHttpError } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { browserCookie } from '#lib/server/client.js';
import { POST as finish } from './+server';
import { POST as start } from './options/+server';

// The endpoints of registering a new passkey with a reset link (ADR-0010 §8; ADR-0023 §2,
// clarification) map the results of `auth` to JSON and cookies (TEST-4), against a real database
// (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: JobQueue;
const context = () => ({ ...test.context, queue, logger: recordingLogger() });
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(context()) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

const site = 'https://householdr.example.org';
const password = 'correct horse battery staple';
const client = { address: '192.0.2.1', userAgent: null };
const on = { 'sign-in': true, 'password-reset': true, passkeys: true };
const resetCookie = '__Host-householdr.reset';
let next = 0;

type Sent = { name: string; value: string };

/** Calls `endpoint` from `origin` with `cookies` and `body`, and returns what came of it. */
const call = async (
  endpoint: typeof start | typeof finish,
  { origin = site, cookies = [] as Sent[], body = {}, flags = on } = {},
) => {
  const set = vi.fn();
  const deleted = vi.fn();
  const url = new URL(`${site}/reset-password/passkey${endpoint === start ? '/options' : ''}`);
  const headers = new Headers({
    origin,
    'content-type': 'application/json',
    cookie: cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; '),
  });
  const event = {
    getClientAddress: () => '192.0.2.1',
    locals: { flags, session: null },
    request: new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }),
    url,
    cookies: {
      get: (name: string) => cookies.find((cookie) => cookie.name === name)?.value,
      set,
      delete: deleted,
    },
  };
  try {
    // A stand-in for SvelteKit's event, with what the endpoints read.
    return { response: await endpoint(event as never), set, deleted };
  } catch (thrown) {
    return { thrown, set, deleted };
  }
};

/** The cookie of a reset link for a new account with a passkey, and its recovery codes. */
const lost = async ({ twoFactor = false } = {}) => {
  const email = `person-${String(++next)}@example.org`;
  const id = await createTestAccount(test.context.auth, { email, password });
  const signedIn = await signInWithPassword(test.context, { email, password }, client);
  const cookie = signedIn.ok ? signedIn.cookies[0] : undefined;
  if (!cookie) throw new Error('Not signed in');
  const headers = new Headers({ cookie: `${cookie.name}=${encodeURIComponent(cookie.value)}` });
  const { session } = await currentSession(test.context.auth, headers);
  if (!session) throw new Error('No session');
  const factor = testPasswordFactor(password);
  await addTestPasskey(context(), session, cookie, client, factor);
  const own = await giveTestRecoveryCodes(context(), id);
  const { recoveryCodes } = twoFactor
    ? await turnOnTestTwoFactor(context(), session, cookie, testPasswordFactor(password, own[0]))
    : { recoveryCodes: own };
  await requestPasswordReset(context(), { email });
  const { rows } = await test.context.db.$client.query<{ id: string }>(
    "select id from auth.account_emails where account_id = $1 and kind = 'password-reset'",
    [id],
  );
  const prepared = await prepareAccountEmail(test.context, rows[0]?.id ?? '');
  if (prepared?.kind !== 'password-reset') throw new Error('No link');
  const link = { name: resetCookie, value: prepared.link.split('/').at(-1) ?? '' };
  return { id, link, recoveryCodes };
};

/** What the browser sends once it made a passkey for the options in `started`. */
const made = async (started: Awaited<ReturnType<typeof call>>, link: Sent) => {
  const { options } = (await started.response?.json()) as {
    options: Parameters<TestAuthenticator['register']>[0];
  };
  const [name, value] = started.set.mock.calls[0] as [string, string];
  return {
    cookies: [link, { name, value }],
    body: { response: testAuthenticator().register(options, site) },
  };
};

describe('a new passkey through a reset link’s endpoints (ADR-0010 §8)', () => {
  it('aren’t there unless the flags of reset links and passkeys are both on (CODE-20)', async () => {
    const { link } = await lost();
    for (const off of ['sign-in', 'password-reset', 'passkeys']) {
      for (const endpoint of [start, finish]) {
        const flags = { ...on, [off]: false };
        const { thrown } = await call(endpoint, { cookies: [link], flags });
        expect([off, isHttpError(thrown, 404)]).toEqual([off, true]);
      }
    }
  });

  it('refuse a request from another site', async () => {
    const { link } = await lost();
    for (const endpoint of [start, finish]) {
      const { thrown } = await call(endpoint, {
        cookies: [link],
        origin: 'https://elsewhere.example.org',
      });
      expect(isHttpError(thrown, 403)).toBe(true);
    }
  });

  it('register it, forget the link and sign nobody in', async () => {
    const { link, recoveryCodes } = await lost();
    const asked = await call(start, { cookies: [link] });
    expect(await asked.response?.json()).toEqual({ error: 'needs-code' });
    const body = { code: recoveryCodes[0] };
    const sent = await made(await call(start, { cookies: [link], body }), link);
    const { response, set, deleted } = await call(finish, sent);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toEqual({});
    // No session: only its browser is recognised from now on (ADR-0010 §2, clarification).
    expect(set).toHaveBeenCalledExactlyOnceWith(
      browserCookie.name,
      expect.any(String),
      browserCookie.options,
    );
    expect(deleted).toHaveBeenCalledExactlyOnceWith(
      resetCookie,
      expect.objectContaining({ path: '/' }),
    );
    const again = await call(finish, sent);
    expect(again.response?.status).toBe(400);
    expect(await again.response?.json()).toEqual({ error: 'expired' });
  });

  it('keep the link when the passkey is refused', async () => {
    const { link } = await lost();
    const { response, deleted } = await call(finish, { cookies: [link], body: { response: {} } });
    expect(response?.status).toBe(400);
    expect(await response?.json()).toEqual({ error: 'failed' });
    expect(deleted).not.toHaveBeenCalled();
  });

  it('give ten new recovery codes with the last one (ADR-0030 §1)', async () => {
    const { id, link, recoveryCodes } = await lost({ twoFactor: true });
    const code = await lastTestRecoveryCode(test.context, id, recoveryCodes);
    const { response } = await call(start, { cookies: [link], body: { code } });
    const answer = (await response?.json()) as { recoveryCodes?: string[] };
    expect(answer.recoveryCodes).toHaveLength(10);
  });

  it('ask for a code while two-factor is on, and say how long to wait after wrong ones', async () => {
    const { link, recoveryCodes } = await lost({ twoFactor: true });
    const attempt = (code?: string) => call(start, { cookies: [link], body: { code } });
    const none = await attempt();
    expect(none.response?.status).toBe(400);
    expect(await none.response?.json()).toEqual({ error: 'needs-code' });
    const sent = await made(await attempt(recoveryCodes[0]), link);
    for (let i = 0; i < 6; i++) {
      expect(await (await attempt('AAAA-AAAA-AAAA-AAAA')).response?.json()).toEqual({
        error: 'incorrect-code',
      });
    }
    const wait = await attempt(recoveryCodes[1]);
    expect(wait.response?.status).toBe(429);
    expect(await wait.response?.json()).toEqual({ error: 'wait', seconds: 1 });
    expect((await call(finish, sent)).response?.status).toBe(200);
  });
});
