import { expect, forceFlags, test } from './fixtures';
import { proxyHeaders } from './proxy';

// The addresses that an assistant's server uses by itself, on the real server (ADR-0053 §5): only a
// request for tokens may come without an origin.

const form = 'application/x-www-form-urlencoded';

test('only a request for tokens may come without an origin', async ({ baseURL, context }) => {
  await forceFlags(context, baseURL, { 'access-keys': true, 'allow-assistants': true });
  const cookie = (await context.cookies()).map(({ name, value }) => `${name}=${value}`).join('; ');
  const ask = async (path: string, headers: Record<string, string> = {}, body = 'a=1') =>
    (
      await fetch(new URL(path, baseURL), {
        method: 'POST',
        headers: { ...proxyHeaders, 'content-type': form, ...headers },
        body,
      })
    ).status;
  // Without its cookies the test's flags don't reach it either, so it finds nothing: SvelteKit let it by.
  expect(await ask('/oauth/token', { cookie })).toBe(404);
  // With an origin it keeps its cookies, and is refused.
  const origin = new URL(baseURL ?? '').origin;
  expect(await ask('/oauth/token', { cookie, origin })).toBe(403);
  for (const type of [form, 'text/plain', 'application/x-householdr-token-request']) {
    const headers = { cookie, origin: 'https://evil.example', 'content-type': type };
    expect(await ask('/oauth/token', headers)).toBe(403);
  }
  for (const path of ['/oauth/token?a=1', '/oauth/token/', '/oauth/other', '/sign-in']) {
    expect(await ask(path, { cookie })).toBe(403);
  }
});

test('a page of another site can’t ask for tokens (SEC-6)', async ({ baseURL, browser }) => {
  const context = await browser.newContext();
  await forceFlags(context, baseURL, { 'access-keys': true, 'allow-assistants': true });
  const page = await context.newPage();
  const address = `${baseURL ?? ''}/oauth/token`;
  await page.route('http://evil.localhost:9/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      headers: { 'referrer-policy': 'no-referrer' },
      body: `<form method="post" action="${address}"><input name="a" value="1"><button>Go</button></form>`,
    }),
  );
  await page.goto('http://evil.localhost:9/');
  const read = await page.evaluate(
    (url) =>
      fetch(url, {
        method: 'POST',
        body: 'a=1',
        headers: { 'content-type': 'application/x-householdr-token-request' },
      }).then(
        () => 'read',
        () => 'blocked',
      ),
    address,
  );
  expect(read).toBe('blocked');
  const answer = page.waitForResponse((response) => response.url() === address);
  await page.getByRole('button').click();
  expect((await answer).status()).toBe(403);
  await context.close();
});

test('the MCP server says where to find out how to connect', async ({ page, context, baseURL }) => {
  await forceFlags(context, baseURL, { 'access-keys': true, 'allow-assistants': true });
  const { origin } = new URL(baseURL ?? '');
  const refused = await page.request.post('/mcp', { data: {} });
  expect(refused.status()).toBe(401);
  const document = `${origin}/.well-known/oauth-protected-resource/mcp`;
  expect(refused.headers()['www-authenticate']).toBe(`Bearer resource_metadata="${document}"`);
  const resource = await page.request.get(document);
  expect(await resource.json()).toMatchObject({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
  });
  const tokens = await page.request.get('/.well-known/oauth-authorization-server');
  expect(await tokens.json()).toMatchObject({
    issuer: origin,
    token_endpoint: `${origin}/oauth/token`,
  });
  expect(tokens.headers()['cache-control']).toBe('no-store');
});
