import type { APIResponse } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { securityHeaders } from '../src/security';
import { expect, forceFlags, signIn, test } from './fixtures';

// Every response of the built server carries the headers of ADR-0017 §4, whoever answers: a page,
// a hook that throws, SvelteKit before any hook, or the files.

/** The headers of ADR-0017 §4 on `response` that aren't as they are set, or null for none. */
const wrong = (response: APIResponse, own: Record<string, string> = {}) => {
  const expected = { ...securityHeaders, ...own };
  const sent = response.headers();
  const names = Object.keys(expected).filter((name) => sent[name] !== expected[name]);
  return names.length > 0 ? names : null;
};

test('every response carries the security headers', async ({
  page,
  context,
  baseURL,
  accounts,
  account,
}) => {
  await forceFlags(context, baseURL, { 'sign-in': true, onboarding: true, 'password-reset': true });
  const household = await accounts.addHousehold(account.email, 'Ash Lane');
  const asked = async (address: string, options: Parameters<typeof page.request.fetch>[1] = {}) =>
    page.request.fetch(address, { maxRedirects: 0, ...options });

  // Signed out: the guard redirects, thrown in a hook.
  const answers: [string, number, APIResponse][] = [
    ['the guard’s redirect', 303, await asked('/account')],
    ['a page’s data, redirected', 200, await asked('/account/__data.json')],
    [
      'a form from another site',
      403,
      await asked('/sign-in', {
        method: 'POST',
        headers: { origin: 'https://elsewhere.example' },
        form: { email: account.email },
      }),
    ],
    ['a trailing slash', 308, await asked('/sign-in/')],
    ['a reserved parameter', 400, await asked('/sign-in?x-sveltekit-none=1')],
    ['the service worker', 200, await asked('/service-worker.js')],
    ['a file asked another way', 405, await asked('/service-worker.js', { method: 'POST' })],
    ['the health endpoint', 200, await asked('/health')],
  ];
  await signIn(page, account, `/households/${household}`);
  answers.push(['the guard’s not found', 404, await asked(`/households/${crypto.randomUUID()}`)]);
  for (const [name, status, response] of answers) {
    expect(response.status(), name).toBe(status);
    expect(wrong(response), name).toBeNull();
  }

  // Whatever SvelteKit draws has the same policy, with its nonce: only that header differs.
  for (const [address, status] of [
    ['/security', 200],
    [`/households/${household}/settings`, 403],
    ['/no-such-page', 404],
    ['/%E0%A4%A', 400],
  ] as const) {
    const response = await asked(address);
    expect(response.status(), address).toBe(status);
    expect(wrong(response), address).toEqual(['content-security-policy']);
    const policy = response.headers()['content-security-policy'] ?? '';
    expect(policy, address).toMatch(/script-src 'self' 'nonce-[\w+/=]+'/);
    for (const directive of [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ]) {
      expect(policy, address).toContain(directive);
    }
  }

  // A page reached through a token link keeps its own referrer policy (§4, clarification).
  expect(wrong(await asked('/reset-password'))).toContain('referrer-policy');
  expect((await asked('/reset-password')).headers()['referrer-policy']).toBe('same-origin');

  // The build's own files never change, so browsers keep them; this one is in the folder of the page's language
  // (ADR-0054 §1).
  const script = await page.locator('link[rel="modulepreload"]').first().getAttribute('href');
  expect(script).toMatch(/^\/_app\/immutable\/en\/entry\//);
  const file = await asked(script ?? '');
  expect(file.status()).toBe(200);
  expect(wrong(file, { 'cache-control': 'public,max-age=31536000,immutable' })).toBeNull();
});

test('so does the error page when a hook fails', async ({ request }) => {
  // A server of its own whose database isn't there: who a session is can't be looked up.
  const server = spawn(process.execPath, ['build-test'], {
    cwd: new URL('..', import.meta.url),
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      ORIGIN: 'http://localhost',
      SESSION_SECRET: 'a secret for this test alone, long enough',
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const stopped = once(server, 'exit');
  try {
    let address: string | undefined;
    for await (const line of createInterface({ input: server.stdout })) {
      address = /Listening on (\S+)/.exec(line)?.[1];
      if (address) break;
    }
    server.stdout.resume();
    const response = await request.get(address ?? '', {
      headers: { accept: 'text/html', cookie: '__Host-householdr.session_token=anyone' },
    });
    expect(response.status()).toBe(500);
    expect(response.headers()['content-type']).toContain('text/html');
    expect(wrong(response)).toBeNull();
  } finally {
    server.kill();
    await stopped;
  }
});
