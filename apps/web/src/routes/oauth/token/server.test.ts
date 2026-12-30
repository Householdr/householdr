import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tokenRequest } from '#lib/server/token-request.js';
import { GET as resource } from '../../.well-known/oauth-protected-resource/mcp/+server';
import { GET as tokens } from '../../.well-known/oauth-authorization-server/+server';
import { POST } from './+server';

// The addresses an assistant finds and uses by itself (ADR-0053 §5). `connections.test.ts` tests what
// the tokens do.

const giveTokens = vi.fn();
vi.mock('@householdr/auth', async (original) => ({
  ...(await original<object>()),
  giveTokens: (_: unknown, form: URLSearchParams): unknown => giveTokens(Object.fromEntries(form)),
}));
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve({}) }));

const origin = 'https://householdr.example.org';
const on = { 'access-keys': true, 'allow-assistants': true };
const off = [
  { ...on, 'allow-assistants': false },
  { ...on, 'access-keys': false },
];
const given = { ok: true, token: 't', renewalToken: 'r', seconds: 3600 };

beforeEach(() => giveTokens.mockReset().mockResolvedValue(given));

const ask = async (headers: Record<string, string> = {}, flags: object = on) => {
  const request = new Request(`${origin}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': tokenRequest, ...headers },
    body: 'grant_type=authorization_code&code=c',
  });
  const response = await POST({ request, locals: { flags } } as unknown as Parameters<
    typeof POST
  >[0]);
  return { status: response.status, body: (await response.json()) as unknown, response };
};

describe('the address for tokens (ADR-0053 §4, §5)', () => {
  it('gives them as OAuth has it, for nobody to keep', async () => {
    const { status, body, response } = await ask();
    expect([status, body]).toEqual([
      200,
      { access_token: 't', token_type: 'Bearer', expires_in: 3600, refresh_token: 'r' },
    ]);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(giveTokens).toHaveBeenCalledWith({ grant_type: 'authorization_code', code: 'c' });
  });

  it.each([
    ['another site', 'https://evil.example', tokenRequest],
    ['our own', origin, 'application/x-www-form-urlencoded'],
    ['none to name', 'null', tokenRequest],
    ['an empty one', '', 'text/plain'],
  ])('refuses every request with an origin: %s', async (_, from, type) => {
    const { status, body } = await ask({ origin: from, 'content-type': type });
    expect([status, body]).toEqual([403, { error: 'other-origin' }]);
    expect(giveTokens).not.toHaveBeenCalled();
  });

  it.each(['application/json', 'text/plain', 'application/x-www-form-urlencoded'])(
    'takes only a form that came without an origin, not %s',
    async (type) => {
      const { status, body } = await ask({ 'content-type': type });
      expect([status, body]).toEqual([400, { error: 'invalid_request' }]);
      expect(giveTokens).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['invalid_grant', 400, 'invalid_grant'],
    ['invalid_client', 400, 'invalid_client'],
    ['limit', 429, 'too-many-requests'],
  ])('says why it refuses: %s', async (error, status, code) => {
    giveTokens.mockResolvedValue({ ok: false, error });
    const refused = await ask();
    expect([refused.status, refused.body]).toEqual([status, { error: code }]);
    expect(refused.response.headers.get('cache-control')).toBe('no-store');
  });

  it.each(off)('isn’t there while either flag is off (CODE-20)', async (flags) => {
    expect((await ask({}, flags)).status).toBe(404);
    expect(giveTokens).not.toHaveBeenCalled();
  });
});

describe('the two documents (ADR-0053 §5)', () => {
  const read = async (get: typeof resource | typeof tokens, flags: object = on) => {
    const event = { locals: { flags }, url: new URL('/x', origin) };
    const response = await (get as (event: unknown) => Promise<Response> | Response)(event);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  it('say what the MCP server is and who gives its tokens', async () => {
    expect((await read(resource)).body).toEqual({
      resource: `${origin}/mcp`,
      resource_name: 'Householdr',
      authorization_servers: [origin],
      bearer_methods_supported: ['header'],
    });
  });

  it('say all that we do, and no more: nothing registers itself, and nothing has a secret', async () => {
    expect((await read(tokens)).body).toEqual({
      issuer: origin,
      authorization_endpoint: `${origin}/allow`,
      token_endpoint: `${origin}/oauth/token`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it.each(off)('aren’t there while either flag is off (CODE-20)', async (flags) => {
    expect([(await read(resource, flags)).status, (await read(tokens, flags)).status]).toEqual([
      404, 404,
    ]);
  });
});
