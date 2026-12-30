import { describe, expect, it } from 'vitest';
import { assistants } from './assistants';
import {
  assistantAnswer,
  authorizationFields,
  readAuthorizationRequest,
} from './authorization-request';

// What an assistant asks our page with, and where the answer goes (ADR-0053 §2, §4).

const origin = 'https://householdr.example.org';
const [chatgpt] = assistants;
const asked = {
  client_id: chatgpt.clientId,
  redirect_uri: chatgpt.returnTo,
  response_type: 'code',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  resource: `${origin}/mcp`,
  state: 'a state & more',
};
const read = (changes: Record<string, string | undefined> = {}, more = '') => {
  const sent = new URLSearchParams();
  for (const [name, value] of Object.entries<string | undefined>({ ...asked, ...changes })) {
    if (value !== undefined) sent.set(name, value);
  }
  return readAuthorizationRequest(new URLSearchParams(`${String(sent)}${more}`), origin);
};

describe('the assistants that can connect (ADR-0053 §2)', () => {
  it('are ChatGPT and Claude, at the addresses of their own public documents', () => {
    expect(assistants.map(({ name, clientId, returnTo }) => [name, clientId, returnTo])).toEqual([
      [
        'ChatGPT',
        'https://chatgpt.com/oauth/client.json',
        'https://chatgpt.com/connector_platform_oauth_redirect',
      ],
      [
        'Claude',
        'https://claude.ai/oauth/mcp-oauth-client-metadata',
        'https://claude.ai/api/mcp/auth_callback',
      ],
    ]);
  });
});

describe('what an assistant asks (ADR-0053 §2, §4)', () => {
  it('is read when all of it is right, with or without what may be left out', () => {
    const request = { assistant: chatgpt, challenge: asked.code_challenge, state: asked.state };
    expect(read()).toEqual({ ok: true, request });
    expect(read({ resource: undefined })).toEqual({ ok: true, request });
    expect(read({ state: undefined })).toEqual({ ok: true, request: { ...request, state: null } });
  });

  it.each([asked.state, undefined])(
    'reads the same again from what we keep of it (%s)',
    (state) => {
      const first = read({ state, scope: 'all', unknown: 'a' });
      if (!first.ok) throw new Error(first.error);
      const kept = authorizationFields(first.request);
      expect(kept.has('scope') || kept.has('unknown')).toBe(false);
      expect(readAuthorizationRequest(kept, origin)).toEqual(first);
    },
  );

  // Nobody we know to send an answer to: our page says so and leads nowhere else.
  it.each([
    ['no app', { client_id: undefined }],
    ['an unknown app', { client_id: 'https://evil.example/client.json' }],
    ['almost an app we know', { client_id: `${chatgpt.clientId}/` }],
    [
      'Claude Code, which keeps its key',
      { client_id: 'https://claude.ai/oauth/claude-code-client-metadata' },
    ],
    ['no return address', { redirect_uri: undefined }],
    ['another return address', { redirect_uri: 'https://evil.example/' }],
    ['a longer return address', { redirect_uri: `${chatgpt.returnTo}/more` }],
    ['a return address with a question', { redirect_uri: `${chatgpt.returnTo}?a=1` }],
    ['the return address in capitals', { redirect_uri: chatgpt.returnTo.toUpperCase() }],
    ['the other assistant’s return address', { redirect_uri: assistants[1].returnTo }],
  ])('is refused on our own page for %s', (_, changes) => {
    expect(read(changes)).toEqual({ ok: false, error: 'unknown-app' });
  });

  it.each([
    ['app', `&client_id=${encodeURIComponent(chatgpt.clientId)}`],
    ['return address', `&redirect_uri=${encodeURIComponent('https://evil.example/')}`],
  ])('is refused on our own page when it names the %s twice', (_, more) => {
    expect(read({}, more)).toEqual({ ok: false, error: 'unknown-app' });
  });

  it.each([
    ['another kind of answer', { response_type: 'token' }, 'unsupported_response_type'],
    ['no kind of answer', { response_type: undefined }, 'invalid_request'],
    ['no proof', { code_challenge: undefined }, 'invalid_request'],
    ['a proof of another length', { code_challenge: 'short' }, 'invalid_request'],
    ['a proof in plain text', { code_challenge_method: 'plain' }, 'invalid_request'],
    ['no kind of proof', { code_challenge_method: undefined }, 'invalid_request'],
    ['another server', { resource: 'https://other.example/mcp' }, 'invalid_target'],
    ['our API', { resource: `${origin}/api/v1` }, 'invalid_target'],
    ['our site without the address', { resource: origin }, 'invalid_target'],
    ['too long a state', { state: 'a'.repeat(2048) }, 'invalid_request'],
    ['a state too long once it is in an address', { state: '/'.repeat(1024) }, 'invalid_request'],
  ])('goes back refused for %s', (_, changes, error) => {
    const refused = read(changes);
    if (refused.ok || refused.error !== 'refused') throw new Error('Not refused');
    const to = new URL(refused.to);
    expect(to.origin + to.pathname).toBe(chatgpt.returnTo);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ error, iss: origin });
    expect(to.searchParams.has('code')).toBe(false);
  });

  it.each([
    'response_type',
    'code_challenge',
    'code_challenge_method',
    'resource',
    'state',
  ] as const)('goes back refused with %s sent twice', (field) => {
    const refused = read({}, `&${field}=${encodeURIComponent(asked[field])}`);
    if (refused.ok || refused.error !== 'refused') throw new Error('Not refused');
    expect(new URL(refused.to).searchParams.get('error')).toBe('invalid_request');
  });
});

describe('the answer to an assistant (ADR-0053 §4)', () => {
  it('names us, and gives back the state as it was, only if there was one', () => {
    const request = { assistant: chatgpt, challenge: asked.code_challenge, state: asked.state };
    const to = new URL(assistantAnswer(request, { code: 'c' }, origin));
    expect(to.origin + to.pathname).toBe(chatgpt.returnTo);
    expect([...to.searchParams]).toEqual([
      ['code', 'c'],
      ['state', asked.state],
      ['iss', origin],
    ]);
    const without = assistantAnswer(
      { ...request, state: null },
      { error: 'access_denied' },
      origin,
    );
    expect([...new URL(without).searchParams]).toEqual([
      ['error', 'access_denied'],
      ['iss', origin],
    ]);
  });
});
