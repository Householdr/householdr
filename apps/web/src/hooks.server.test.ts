import { readdirSync } from 'node:fs';
import {
  addAdult,
  accountExport,
  agreeToDeletion,
  createHousehold,
  membership,
  utcDay,
} from '@householdr/application';
import { lastOpenedOn } from '@householdr/application/testing';
import {
  liftSuspension,
  sessionCookie,
  signInWithPassword,
  suspendAccount,
  type Cookie,
} from '@householdr/auth';
import { addTestChild, createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect, type RequestEvent } from '@sveltejs/kit';
import type { CaughtError, Handle, ResolveOptions } from '@sveltejs/kit/hooks';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authenticate,
  flag,
  guard,
  handleError,
  init,
  keepReferrer,
  leadBack,
  localise,
} from './hooks.server';
import { cookieName } from './lib/paraglide/runtime.js';
import * as currentFlags from './lib/server/current-flags';
import { securityHeaders } from './security';

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('./lib/server/current-flags', { spy: true });
vi.mock('./lib/server/auth', async (original) => ({
  ...(await original<object>()),
  authContext: () => Promise.resolve(test.context),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const page =
  '<html lang="%paraglide.lang%" data-theme="%householdr.theme%"><meta media="%householdr.light%"><meta media="%householdr.dark%"><script>import("/_app/immutable/entry/start.js")</script></html>';

/**
 * Runs `work` with the clock far on, given that day in UTC: later than today, the day the database
 * gives new accounts and households, whenever this runs (TEST-2).
 */
const later = async (work: (day: string) => Promise<void>) => {
  const { clock } = test.context;
  const far = Temporal.Duration.from({ hours: 100 * 365 * 24 });
  clock.advance(far);
  try {
    await work(utcDay(clock));
  } finally {
    clock.advance(far.negated());
  }
};

// The hooks run one by one: SvelteKit's `sequence` needs the store of a running server.

/** Runs `hook` on a request for a page, rendering `page` the way SvelteKit would. */
const respond = (
  hook: Handle,
  headers: Record<string, string> = {},
  locals = {},
  cookies: Record<string, string> = {},
  route: string | null = '/',
  params: Record<string, string> = {},
  set = vi.fn(),
) => {
  const request = new Request('https://householdr.example.org/', { headers });
  return hook({
    event: {
      request,
      url: new URL(request.url),
      route: { id: route },
      params,
      locals,
      cookies: { get: (name: string) => cookies[name], set },
    } as unknown as RequestEvent,
    resolve: async (_event, options?: ResolveOptions) => {
      const html = (await options?.transformPageChunk?.({ html: page, done: true })) ?? page;
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    },
  });
};

describe('the start of the server', () => {
  beforeEach(() => {
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/householdr');
    vi.stubEnv('ORIGIN', 'https://householdr.example.org');
    vi.stubEnv('SESSION_SECRET', 'a-secret-of-at-least-32-characters');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('stops on a setting it needs that is missing', () => {
    vi.stubEnv('DATABASE_URL', '');
    expect(() => init()).toThrow('Set DATABASE_URL (.env.example).');
  });

  it('stops on an origin with anything after the host', () => {
    vi.stubEnv('ORIGIN', 'https://householdr.example.org/');
    expect(() => init()).toThrow('Set ORIGIN to an address with nothing after the host');
  });

  it('stops on a session secret that is too short (SEC-1)', () => {
    vi.stubEnv('SESSION_SECRET', 'too short');
    expect(() => init()).toThrow('Set SESSION_SECRET to at least 32 characters');
  });

  it('stops on a mistake in the TOTP keys, without repeating one (ADR-0017 §7, SEC-3)', () => {
    vi.stubEnv('TOTP_ENCRYPTION_KEYS', `1:${'not-a-real-key'.padEnd(43, '-')}`);
    for (const current of ['', '2']) {
      vi.stubEnv('TOTP_ENCRYPTION_KEY_CURRENT', current);
      expect(() => init()).toThrow(/^Set (?!.*not-a-real-key).*TOTP_ENCRYPTION_KEY_CURRENT/);
    }
    vi.stubEnv('TOTP_ENCRYPTION_KEYS', 'not-a-real-key');
    expect(() => init()).toThrow(/^Write TOTP_ENCRYPTION_KEYS as (?!.*not-a-real-key)/);
    vi.stubEnv('TOTP_ENCRYPTION_KEYS', '1:not-a-real-key');
    vi.stubEnv('TOTP_ENCRYPTION_KEY_CURRENT', '1');
    expect(() => init()).toThrow(/^Give each key in TOTP_ENCRYPTION_KEYS (?!.*not-a-real-key)/);
    // Without any, the app starts, and offers no two-factor.
    vi.stubEnv('TOTP_ENCRYPTION_KEYS', '');
    vi.stubEnv('TOTP_ENCRYPTION_KEY_CURRENT', '');
    expect(() => init()).not.toThrow();
  });
});

describe('the theme of a page (ADR-0011 §3)', () => {
  const themeOf = async (kept: string | undefined) => {
    const locals = { flags: {}, session: null };
    const cookies: Record<string, string> = kept ? { '__Host-householdr.theme': kept } : {};
    const response = await respond(localise, {}, locals, cookies);
    const html = await response.text();
    const bar = Array.from(html.matchAll(/media="([^"]*)"/g), ([, media]) => media);
    return { theme: /data-theme="([^"]*)"/.exec(html)?.[1], bar };
  };

  it('is the one chosen on this browser, or the device’s own', async () => {
    expect((await themeOf('dark')).theme).toBe('dark');
    expect((await themeOf('light')).theme).toBe('light');
    expect((await themeOf(undefined)).theme).toBe('system');
    // Never what else a cookie says, which would be in the page (SEC-4).
    expect((await themeOf('"><b>')).theme).toBe('system');
  });

  it('gives the browser’s own bar its colour, light before dark (ADR-0048 §1)', async () => {
    expect((await themeOf('light')).bar).toEqual(['all', 'not all']);
    expect((await themeOf('dark')).bar).toEqual(['not all', 'all']);
    expect((await themeOf(undefined)).bar).toEqual([
      '(prefers-color-scheme: light)',
      '(prefers-color-scheme: dark)',
    ]);
  });
});

describe('the language of a page (ADR-0016 §1)', () => {
  const dutch = { 'accept-language': 'nl-BE,nl;q=0.9' };
  const chosen = (language: string) => ({ '__Host-householdr.language': language });
  const signedIn = (culture: string) => ({ session: { id: 'session', accountId: 'a', culture } });
  /** The language of the page for a browser that asks for Dutch, unless `headers` says otherwise. */
  const languageOf = async (
    locals: object,
    cookies = {},
    headers: Record<string, string> = dutch,
  ) => {
    const flags = { 'choose-language': true };
    const response = await respond(localise, headers, { flags, session: null, ...locals }, cookies);
    return /lang="([^"]*)"/.exec(await response.text())?.[1];
  };

  it('is English for everyone while the flag is off, whatever they chose (CODE-20)', async () => {
    const flags = { 'choose-language': false };
    expect(await languageOf({ flags })).toBe('en');
    expect(await languageOf({ flags }, chosen('nl'))).toBe('en');
    expect(await languageOf({ flags, ...signedIn('nl-BE') })).toBe('en');
  });

  it('is the browser’s before signing in, or English when the app doesn’t have it', async () => {
    expect(await languageOf({})).toBe('nl');
    expect(await languageOf({}, {}, { 'accept-language': 'fr-BE,nl;q=0.8,en;q=0.5' })).toBe('nl');
    expect(await languageOf({}, {}, { 'accept-language': 'de-BE' })).toBe('en');
    expect(await languageOf({}, {}, {})).toBe('en');
  });

  it('is the one chosen on the browser before signing in, if it is one (§2)', async () => {
    expect(await languageOf({}, chosen('en'))).toBe('en');
    expect(await languageOf({}, chosen('fr'))).toBe('nl');
  });

  it('is the only one in the scripts the page asks for (ADR-0054 §2)', async () => {
    const locals = { flags: { 'choose-language': true }, session: null };
    const scripts = async (cookies = {}) => {
      const html = await (await respond(localise, dutch, locals, cookies)).text();
      return /import\("([^"]*)"\)/.exec(html)?.[1];
    };
    expect(await scripts()).toBe('/_app/immutable/nl/entry/start.js');
    // Never what else a cookie says: only a language the app has names a folder.
    for (const code of ['../nl', 'xx', '"><b>']) {
      expect(await scripts({ ...chosen(code), [cookieName]: code })).toBe(
        '/_app/immutable/nl/entry/start.js',
      );
    }
  });

  it('is the account’s once signed in, whatever the browser says (§2)', async () => {
    expect(await languageOf(signedIn('en-BE'), chosen('nl'))).toBe('en');
    expect(await languageOf(signedIn('nl-NL'), chosen('en'), {})).toBe('nl');
    expect(await languageOf(signedIn('de-BE'))).toBe('en');
  });

  it('is French only while its own flag is on (CODE-20)', async () => {
    const flags = { 'choose-language': true, french: true };
    const french = { 'accept-language': 'fr-BE,nl;q=0.8,en;q=0.5' };
    expect(await languageOf({ flags }, {}, french)).toBe('fr');
    expect(await languageOf({ flags }, chosen('fr'))).toBe('fr');
    expect(await languageOf({ flags, ...signedIn('fr-BE') })).toBe('fr');
    expect(await languageOf(signedIn('fr-BE'), {}, french)).toBe('en');
    // Whatever its order, and however the browser writes it.
    // A weight of 0 is a language the browser won't have.
    const refused = { 'accept-language': 'fr;q=0, nl;q=0.4' };
    expect(await languageOf({ flags }, {}, refused)).toBe('nl');
    expect(await languageOf({ flags }, {}, { 'accept-language': 'fr;q=0' })).toBe('en');
    const mixed = { 'accept-language': 'en;q=0.1, FR ;q=0.9,de, nl;q=0.4' };
    expect(await languageOf({}, {}, mixed)).toBe('nl');
    expect(await languageOf({ flags }, {}, mixed)).toBe('fr');
  });
});

describe('the security headers (ADR-0017 §4)', () => {
  // That every response carries them is tested against the built server, end to end.
  it('are the ones of the ADR', () => {
    expect(securityHeaders).toMatchObject({
      'cache-control': 'private, no-store',
      'strict-transport-security': 'max-age=63072000',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'cross-origin-opener-policy': 'same-origin',
    });
    const policy = securityHeaders['content-security-policy']?.split('; ');
    expect(policy).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        "script-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        "img-src 'self' data: blob:",
        "connect-src 'self'",
      ]),
    );
  });

  it('keep the camera, and leave passkeys and Web Share at their default', () => {
    const policy = securityHeaders['permissions-policy'] ?? '';
    const features = Object.fromEntries(
      policy.split(', ').map((entry) => entry.split('=') as [string, string]),
    );
    expect(features.camera).toBe('(self)');
    expect(features.geolocation).toBe('()');
    expect(features.microphone).toBe('()');
    expect(features.payment).toBe('()');
    expect(features).not.toHaveProperty('publickey-credentials-get');
    expect(features).not.toHaveProperty('publickey-credentials-create');
    expect(features).not.toHaveProperty('web-share');
  });

  it('send no referrer to other sites from the pages a token link leads to (§4, clarification)', async () => {
    for (const route of [
      '/reset-password/[token]',
      '/reset-password',
      '/reset-password/passkey/options',
      '/reset-password/passkey',
      '/sign-up/[token]',
      '/sign-up/household',
      '/sign-up/household/passkey/options',
      '/sign-up/household/passkey',
      '/invitations/[token]',
      '/invitation',
      '/invitation/passkey/options',
      '/invitation/passkey',
      '/guardian-invitations/[token]',
      '/guardian-invitation',
      '/change-email/[token]',
      '/change-email',
      '/approve-device/[code]',
      '/approve-device',
      '/stop-take-over/[token]',
      '/stop-take-over',
      '/calendar/[token].ics',
      '/allow',
    ]) {
      const headers = (await respond(keepReferrer, {}, {}, {}, route)).headers;
      expect(headers.get('referrer-policy')).toBe('same-origin');
    }
    for (const route of ['/forgot-password', '/sign-up']) {
      const elsewhere = (await respond(keepReferrer, {}, {}, {}, route)).headers;
      expect(elsewhere.get('referrer-policy')).toBeNull();
    }
  });
});

describe('the page where someone allows an assistant (ADR-0053 §5)', () => {
  const formAction = async (route: string, changes: Record<string, string> = {}) => {
    const url = new URL('https://householdr.example.org/allow');
    const fields = {
      client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      ...{ response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' },
      ...changes,
    };
    url.search = new URLSearchParams(fields).toString();
    const headers = { 'content-security-policy': "base-uri 'none'; form-action 'self'; img-src *" };
    const response = await leadBack({
      event: { url, route: { id: route } } as unknown as RequestEvent,
      resolve: () => Promise.resolve(new Response('', { headers })),
    });
    return response.headers.get('content-security-policy');
  };

  it('lets its form lead back to the assistant that asks, and to nothing else', async () => {
    expect(await formAction('/allow')).toBe(
      "base-uri 'none'; form-action 'self' https://claude.ai/api/mcp/auth_callback; img-src *",
    );
    const same = "base-uri 'none'; form-action 'self'; img-src *";
    expect(await formAction('/sign-in')).toBe(same);
    expect(await formAction('/allow', { redirect_uri: 'https://evil.example/' })).toBe(same);
    expect(await formAction('/allow', { client_id: 'https://evil.example/' })).toBe(same);
  });
});

describe('the flags of a request (ADR-0015 §3)', () => {
  it('are evaluated once, at their defaults on an instance without Flipt', async () => {
    const locals = {} as App.Locals;
    await respond(flag, {}, locals);
    expect(locals.flags).toEqual({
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
    });
  });

  it('are those of the household in the address', async () => {
    const asked = vi.spyOn(currentFlags, 'currentFlags');
    await respond(flag, {}, {}, {}, '/households/[household]/plan', { household: 'ash-lane' });
    await respond(flag, {}, {}, {}, '/households/[household]/plan', { household: 'ASH-LANE' });
    await respond(flag, {}, {}, {}, '/account');
    expect(asked.mock.calls.map(([, household]) => household)).toEqual([
      ...['ash-lane', 'ash-lane'],
      undefined,
    ]);
  });

  it('can be forced by a test, in the test build (ADR-0015 §10)', async () => {
    const locals = {} as App.Locals;
    await respond(flag, {}, locals, { 'test-flags': 'reminders=off' });
    expect(locals.flags).toEqual({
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
      reminders: false,
    });
  });
});

describe('who a request is signed in as (ADR-0010 §6)', () => {
  /** A cookie as the browser sends it back. */
  const sent = ({ name, value }: Cookie) => `${name}=${encodeURIComponent(value)}`;

  it('is the account of a valid session cookie, with its culture (ADR-0008 §6)', async () => {
    const email = 'robin@example.org';
    const password = 'correct horse battery staple';
    const accountId = await createTestAccount(test.context.auth, { email, password });
    const result = await signInWithPassword(
      test.context,
      { email, password },
      { address: '192.0.2.1', userAgent: null },
    );
    if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
    const [cookie] = result.cookies;
    if (!cookie) throw new Error('No cookie');
    const locals = {} as App.Locals;
    await respond(authenticate, { cookie: sent(cookie) }, locals, {
      [sessionCookie]: cookie.value,
    });
    expect(locals.session).toEqual({
      id: expect.any(String) as string,
      accountId,
      name: 'Robin',
      culture: 'en-BE',
      managed: false,
      approved: false,
      keepsTasks: false,
    });
  });

  it('keeps the day the account was last used (ADR-0012 §2, clarification)', async () => {
    const [email, password] = ['kim@example.org', 'correct horse battery staple'];
    const accountId = await createTestAccount(test.context.auth, { email, password });
    const client = { address: '192.0.2.1', userAgent: null };
    const result = await signInWithPassword(test.context, { email, password }, client);
    const cookie = result.ok ? result.cookies[0] : undefined;
    if (!cookie) throw new Error('Not signed in');
    await later(async (day) => {
      await respond(authenticate, { cookie: sent(cookie) }, {}, { [sessionCookie]: cookie.value });
      const file = await accountExport({ ...test.context, templateName: String }, accountId);
      expect(file?.account.lastUsedOn).toBe(day);
    });
  });

  it('is no one while the account is suspended (ADR-0018 §8, clarifications)', async () => {
    const [email, password] = ['sam@example.org', 'correct horse battery staple'];
    await createTestAccount(test.context.auth, { email, password });
    await suspendAccount(
      test.context,
      { email, reason: 'taken-over', caseNumber: '1' },
      { preview: false },
    );
    // A session that started just as it was suspended.
    const { headers } = await test.context.auth.api.signInEmail({
      body: { email, password },
      returnHeaders: true,
    });
    const cookie = headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const locals = {} as App.Locals;
    await respond(authenticate, { cookie }, locals, { [sessionCookie]: 'sent' });
    expect(locals.session).toBeNull();
  });

  it('sets the cookie again once a day while a session is used, and clears it once it ended (ADR-0010 §6)', async () => {
    const [email, password] = ['alex@example.org', 'correct horse battery staple'];
    await createTestAccount(test.context.auth, { email, password });
    const client = { address: '192.0.2.1', userAgent: null };
    const result = await signInWithPassword(test.context, { email, password }, client);
    const cookie = result.ok ? result.cookies[0] : undefined;
    if (!cookie) throw new Error('Not signed in');
    const locals = {} as App.Locals;
    const cookiesSet = async () => {
      const set = vi.fn();
      const received = { [sessionCookie]: cookie.value };
      await respond(authenticate, { cookie: sent(cookie) }, locals, received, '/', {}, set);
      return set.mock.calls;
    };
    expect(await cookiesSet()).toEqual([]);
    const { $client } = test.context.db;
    const { id } = locals.session ?? {};
    // As if it was last extended two days ago.
    await $client.query(
      "update auth.sessions set expires_at = expires_at - interval '2 days' where id = $1",
      [id],
    );
    const days30 = 30 * 24 * 60 * 60;
    expect(await cookiesSet()).toEqual([
      [sessionCookie, cookie.value, expect.objectContaining({ maxAge: days30, path: '/' })],
    ]);
    await $client.query('delete from auth.sessions where id = $1', [id]);
    expect(await cookiesSet()).toContainEqual([
      sessionCookie,
      '',
      expect.objectContaining({ maxAge: 0, path: '/' }),
    ]);
    expect(locals.session).toBeNull();
  });

  it.each([
    ['the address of a calendar (ADR-0041)', '/calendar/[token].ics'],
    ['the API (ADR-0025 §4)', '/api/v1/tasks'],
    ['the API’s way to mark one done', '/api/v1/tasks/[id]/done'],
    ['the MCP server (ADR-0026 §2)', '/mcp'],
    ['the address for an assistant’s tokens (ADR-0053 §5)', '/oauth/token'],
    ['what it says of itself', '/.well-known/oauth-protected-resource/mcp'],
    ['what it says of its tokens', '/.well-known/oauth-authorization-server'],
  ])('is no one at %s, where the cookie isn’t read', async (_, id) => {
    const reads = vi.fn(() => 'sent');
    const route = { id };
    const locals = { session: undefined } as unknown as App.Locals;
    const event = { locals, route, cookies: { get: reads } } as unknown as RequestEvent;
    await authenticate({ event, resolve: () => Promise.resolve(new Response()) });
    expect(locals.session).toBeNull();
    expect(reads).not.toHaveBeenCalled();
  });

  describe('with a body', () => {
    /** A post with `cookie` whose body the test sends, and what the route it reaches makes of it. */
    const posting = (cookie: Cookie, read = true) => {
      let body!: ReadableStreamDefaultController<Uint8Array>;
      const request = new Request('https://householdr.example.org/', {
        method: 'POST',
        headers: {
          cookie: sent(cookie),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller) }),
        duplex: 'half',
      } as RequestInit);
      const set = vi.fn();
      const route = vi.fn(async ({ request: received }: RequestEvent) => {
        if (!read) return new Response('unread');
        return new Response((await received.formData()).get('name') as string);
      });
      const event = {
        request,
        route: { id: '/' },
        locals: {},
        cookies: { get: () => cookie.value, set },
      } as unknown as RequestEvent;
      return {
        event,
        set,
        route,
        answer: Promise.resolve(authenticate({ event, resolve: route })),
        send: (part: string) => {
          body.enqueue(new TextEncoder().encode(part));
        },
        end: () => {
          body.close();
        },
        fail: (error: Error) => {
          body.error(error);
        },
      };
    };

    /** Someone signed in, and a way to say their session was last extended two days ago. */
    const signedIn = async (name: string) => {
      const [email, password] = [`${name}@example.org`, 'correct horse battery staple'];
      const accountId = await createTestAccount(test.context.auth, { email, password });
      const client = { address: '192.0.2.1', userAgent: null };
      const result = await signInWithPassword(test.context, { email, password }, client);
      const cookie = result.ok ? result.cookies[0] : undefined;
      if (!cookie) throw new Error('Not signed in');
      const daysAgo = () =>
        test.context.db.$client.query(
          "update auth.sessions set expires_at = expires_at - interval '2 days' where user_id = $1",
          [accountId],
        );
      return { accountId, cookie, daysAgo };
    };

    /** Long enough for a request that waits for nothing to have reached its route. */
    const aMoment = () => new Promise((resolve) => setTimeout(resolve, 300));

    it('is looked up when the request is complete, and the route still reads the form', async () => {
      const { accountId, cookie, daysAgo } = await signedIn('body-whole');
      const { event, set, route, answer, send, end } = posting(cookie);
      send('name=Ash');
      await aMoment();
      expect(route).not.toHaveBeenCalled();
      expect(set).not.toHaveBeenCalled();
      await daysAgo();
      send('+Lane');
      end();
      expect(await (await answer).text()).toBe('Ash Lane');
      expect(event.locals.session).toMatchObject({ accountId });
      // Only a lookup after that extends the session, and sends its cookie again.
      expect(set).toHaveBeenCalledTimes(1);
    });

    it('leaves a body that is too large or breaks off to the route, as it is', async () => {
      const { cookie } = await signedIn('body-broken');
      const error = Object.assign(new Error('Payload Too Large'), { status: 413 });
      const form = posting(cookie);
      form.send('name=');
      form.fail(error);
      await expect(form.answer).rejects.toBe(error);
      const unread = posting(cookie, false);
      unread.fail(error);
      expect(await (await unread.answer).text()).toBe('unread');
    });

    it('waits for no body with a cookie that isn’t a session', async () => {
      const { event, route, answer, end } = posting({
        name: sessionCookie,
        value: 'forged.forged',
        options: { path: '/' },
      });
      await vi.waitFor(() => {
        expect(route).toHaveBeenCalled();
      });
      expect(event.locals.session).toBeNull();
      end();
      await answer;
    });
  });

  it('is no one without a cookie, or with one that isn’t a session', async () => {
    const locals = {} as App.Locals;
    await respond(authenticate, {}, locals);
    expect(locals.session).toBeNull();
    const forged = { name: sessionCookie, value: 'forged.forged', options: { path: '/' } };
    await respond(authenticate, { cookie: sent(forged) }, locals, { [sessionCookie]: 'forged' });
    expect(locals.session).toBeNull();
  });
});

describe('the guard (ADR-0017 §2)', () => {
  const signedOut = { session: null } as App.Locals;
  const signedIn = { session: { id: 'session', accountId: 'account' } } as App.Locals;
  const outcome = async (
    locals: App.Locals,
    route: string | null,
    params: Record<string, string> = {},
  ) => {
    try {
      return (await respond(guard, {}, locals, {}, route, params)).status;
    } catch (thrown) {
      if (isRedirect(thrown)) return `→ ${thrown.location}`;
      return isHttpError(thrown) ? thrown.status : thrown;
    }
  };

  it('sends a request without a session to the sign-in page, on every route but the open ones', async () => {
    const open = [
      '/sign-in',
      '/sign-in/passkey/options',
      '/sign-in/passkey',
      '/sign-in/two-factor',
      '/sign-in/device',
      '/sign-in/device/session',
      '/change-child',
      '/suspended',
      '/language',
      '/approve-device/[code]',
      '/forgot-password',
      '/recovery-code',
      '/reset-password',
      '/reset-password/passkey/options',
      '/reset-password/passkey',
      '/reset-password/[token]',
      '/sign-up',
      '/sign-up/[token]',
      '/sign-up/household',
      '/sign-up/household/passkey/options',
      '/sign-up/household/passkey',
      '/invitations/[token]',
      '/invitation',
      '/invitation/passkey/options',
      '/invitation/passkey',
      '/guardian-invitations/[token]',
      '/guardian-invitation',
      '/health',
      '/calendar/[token].ics',
      '/api/v1/tasks',
      '/api/v1/tasks/[id]/done',
      '/mcp',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server',
      '/oauth/token',
      '/allow',
      '/unsubscribe/[token]',
      '/unsubscribe',
      '/stop-take-over/[token]',
      '/stop-take-over',
      '/.well-known/security.txt',
    ];
    // Every folder of the routes with a page or an endpoint, so a new one is asked for too.
    const routes = readdirSync(new URL('./routes', import.meta.url), { recursive: true })
      .map((file) => `/${String(file)}`)
      .filter((file) => /\/\+(page|server)[@.][^/]*$/.test(file))
      .map((file) => file.replace(/\/\+[^/]*$/, '') || '/');
    expect(routes).toEqual(expect.arrayContaining(open));
    for (const route of routes) {
      const expected = open.includes(route) ? 200 : '→ /sign-in';
      expect(await outcome(signedOut, route), route).toBe(expected);
    }
  });

  it('keeps the page that was opened signed out, but not what a form sent (ADR-0010 §2)', async () => {
    const sentTo = async (path: string, method = 'GET') => {
      const url = new URL(path, 'https://householdr.example.org');
      const event = {
        request: new Request(url, { method }),
        url,
        route: { id: path.startsWith('/change') ? '/change-email/[token]' : '/security' },
        params: {},
        locals: { session: null },
      } as unknown as RequestEvent;
      const thrown: unknown = await Promise.resolve(
        guard({ event, resolve: () => Promise.resolve(new Response()) }),
      ).catch((error: unknown) => error);
      return isRedirect(thrown) && thrown.location;
    };
    expect(await sentTo('/security')).toBe('/sign-in?next=/security');
    expect(await sentTo('/security?confirmed')).toBe('/sign-in?next=/security');
    expect(await sentTo('/security', 'POST')).toBe('/sign-in');
    // A link with a secret in it goes nowhere else (ADR-0017 §4).
    expect(await sentTo('/change-email/a-token')).toBe('/sign-in');
  });

  it('lets a request with a session through', async () => {
    expect(await outcome(signedIn, '/security')).toBe(200);
  });

  it('leaves an address without a route to the error page', async () => {
    expect(await outcome(signedOut, null)).toBe(200);
  });

  describe('in a household', () => {
    const route = '/households/[household]';
    let next = 0;
    /** A new account, signed in, and a household it founded. */
    const founder = async () => {
      const email = `founder-${String(++next)}@example.org`;
      const password = 'correct horse battery staple';
      const accountId = await createTestAccount(test.context.auth, { email, password });
      const result = await createHousehold(
        {
          db: test.context.db,
          actor: { account: accountId, twoFactor: true },
          account: { id: accountId, managed: false, guardians: [] },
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
      if (!result.ok) throw new Error(`No household: ${result.error}`);
      const locals = { session: { id: 'session', accountId } } as App.Locals;
      return { locals, email, household: result.householdId, member: result.memberId };
    };

    it('lets a member in, as the member they are there', async () => {
      const { locals, household, member } = await founder();
      expect(await outcome(locals, route, { household })).toBe(200);
      expect(locals.membership).toEqual({
        householdId: household,
        member: { id: member, role: 'head', hasAccount: true, twoFactor: false },
      });
    });

    it('leads from what is only about dividing to the household of one, until someone joins (ADR-0036 §2)', async () => {
      const { locals, household, member } = await founder();
      const dividing = ['balances', 'balances/[member]', 'shares', 'comparisons', 'plan/extra'].map(
        (page) => `${route}/${page}`,
      );
      for (const page of [...dividing, `${route}/comparisons/first`]) {
        expect(await outcome(locals, page, { household }), page).toBe(`→ /households/${household}`);
      }
      expect(await outcome(locals, `${route}/tasks`, { household })).toBe(200);
      const head = { id: member, role: 'head' as const, hasAccount: true, twoFactor: true };
      const context = { ...test.context, householdId: household, member: head };
      expect(await addAdult(context, { name: 'Kim' })).toMatchObject({ ok: true });
      for (const page of dividing)
        expect(await outcome(locals, page, { household }), page).toBe(200);
    });

    it('keeps the day a member last opened it (ADR-0012 §2, clarification)', async () => {
      const { locals, household } = await founder();
      const { locals: other } = await founder();
      await later(async (day) => {
        expect(await outcome(other, route, { household })).toBe(404);
        expect(await lastOpenedOn(test.context.db, household)).not.toBe(day);
        expect(await outcome(locals, route, { household })).toBe(200);
        expect(await lastOpenedOn(test.context.db, household)).toBe(day);
      });
    });

    it('is not found for anyone else, whether or not the household exists', async () => {
      const { household } = await founder();
      const { locals } = await founder();
      expect(await outcome(locals, route, { household })).toBe(404);
      expect(await outcome(locals, route, { household: crypto.randomUUID() })).toBe(404);
      expect(await outcome(locals, route, { household: 'not-a-household' })).toBe(404);
      expect(locals.membership).toBeNull();
    });

    it('sends the head of a closed household to the page that restores it (ADR-0012 §6)', async () => {
      const { locals, household, member } = await founder();
      const { locals: other } = await founder();
      const context = {
        ...test.context,
        householdId: household,
        member: { id: member, role: 'head' as const, hasAccount: true, twoFactor: true },
        recentSignIn: true,
      };
      const closing = await agreeToDeletion(context, { step: 'start-closes' });
      expect(closing).toEqual({ ok: true, closed: true });
      expect(await outcome(locals, route, { household })).toBe(`→ /closed-households/${household}`);
      expect(await outcome(other, route, { household })).toBe(404);
    });

    it('sends a child of a paused household to the page that says so (ADR-0018 §8)', async () => {
      const { household, email } = await founder();
      const child = await addTestChild(test.context.db, household);
      const locals = { session: { id: 'session', accountId: child } } as App.Locals;
      expect(await outcome(locals, route, { household })).toBe(200);
      const suspending = { email, reason: 'lost-access', caseNumber: '1' };
      await suspendAccount(test.context, suspending, { preview: false });
      expect(await outcome(locals, route, { household })).toBe('→ /paused');
      // So does someone who turned 18, whose account has no address of its own yet (ADR-0010 §7).
      await test.context.db.$client.query(
        `begin; select set_config('householdr.household_id', '${household}', true);
        update members set role = 'adult', birth_date = null where account_id = '${child}'; commit`,
      );
      const now = await membership(test.context, child, household);
      expect(now?.role).toBe('adult');
      expect(await outcome(locals, route, { household })).toBe('→ /paused');
      await liftSuspension(test.context, { email });
      expect(await outcome(locals, route, { household })).toBe(200);
    });

    it('sends a request without a session to the sign-in page first', async () => {
      const { household } = await founder();
      expect(await outcome(signedOut, route, { household })).toBe('→ /sign-in');
    });
  });
});

describe('the log of a failed request (SEC-3, CODE-3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** What the hook answers to `caught` on a page reached through a link, and what it logs. */
  async function failed(caught: CaughtError) {
    const lines: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((line) => {
      lines.push(String(line));
      return true;
    });
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const url = new URL('https://householdr.example.org/reset-password/a-link?next=somewhere');
    const event = {
      url,
      request: new Request(url, { method: 'POST', headers: { authorization: 'Bearer a-key' } }),
      route: { id: '/reset-password/[token]' },
      params: { token: 'a-link' },
    } as unknown as RequestEvent;
    const answer = await handleError({ ...caught, event });
    expect(printed).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    return { answer, lines };
  }

  it('names the method, the route and a failed query’s cause, without its values, the address or a key', async () => {
    const error: unknown = await membership(test.context, 'Robin', crypto.randomUUID()).catch(
      (thrown: unknown) => thrown,
    );
    expect(String(error)).toContain('params: Robin');
    const { lines } = await failed({ kind: 'unknown', error });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      level: 'error',
      event: 'request.failed',
      method: 'POST',
      route: '/reset-password/[token]',
      status: 500,
      message: expect.stringMatching(/^Failed query: /) as string,
      code: '22P02',
    });
    expect(lines[0]).not.toMatch(/Robin|a-link|somewhere|a-key/);
  });

  it('leaves the answer to the visitor as it is', async () => {
    const { answer } = await failed({ kind: 'unknown', error: new Error('unexpected') });
    expect(answer).toBeUndefined();
  });

  it('has nothing on an expected error or a page that isn’t there', async () => {
    const error = { status: 404, message: 'Not Found' };
    expect(await failed({ kind: 'app', error })).toEqual({ answer: undefined, lines: [] });
    expect(await failed({ kind: 'framework', error })).toEqual({ answer: undefined, lines: [] });
  });
});
