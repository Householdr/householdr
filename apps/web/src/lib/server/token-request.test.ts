import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { takeTokenRequest, tokenRequest } from './token-request';

// The one request that may come without an origin (ADR-0053 §5). `e2e/assistant-addresses.e2e.ts` has
// the same against the real server, where SvelteKit's own check answers.

const form = 'application/x-www-form-urlencoded';
type Asked = Partial<Pick<IncomingMessage, 'method' | 'url' | 'headers'>>;
const taken = (changes: Asked = {}) => {
  const headers = { 'content-type': form, cookie: 'a=1' };
  const request = { method: 'POST', url: '/oauth/token', headers, ...changes };
  takeTokenRequest(request);
  return request.headers;
};

describe('a request for tokens without an origin (ADR-0053 §5)', () => {
  it.each([form, `${form}; charset=utf-8`, form.toUpperCase()])(
    'as %s gets a type of its own',
    (type) => {
      expect(taken({ headers: { 'content-type': type } })).toEqual({
        'content-type': tokenRequest,
      });
    },
  );

  it.each([form, 'text/plain', undefined])('loses its cookies, whatever its type (%s)', (type) => {
    expect(taken({ headers: { 'content-type': type, cookie: 'a=1' } })).not.toHaveProperty(
      'cookie',
    );
  });

  it.each(['text/plain', 'multipart/form-data; boundary=a', 'application/json', ''])(
    'keeps another type: %s',
    (type) => {
      expect(taken({ headers: { 'content-type': type } })).toEqual({ 'content-type': type });
    },
  );
});

describe('any other request', () => {
  it.each([
    [
      'with an origin',
      { headers: { 'content-type': form, cookie: 'a=1', origin: 'https://a.example' } },
    ],
    [
      'with no origin to name',
      { headers: { 'content-type': form, cookie: 'a=1', origin: 'null' } },
    ],
    ['with an empty origin', { headers: { 'content-type': form, cookie: 'a=1', origin: '' } }],
    ['that isn’t a POST', { method: 'PUT' }],
    ['to another address', { url: '/sign-in' }],
    ['to an address below it', { url: '/oauth/token/more' }],
    ['with a slash after it', { url: '/oauth/token/' }],
    ['with a question', { url: '/oauth/token?a=1' }],
    ['to it by its whole address', { url: 'https://householdr.example.org/oauth/token' }],
    ['to it in capitals', { url: '/OAuth/token' }],
  ])('%s stays as it is', (_, changes) => {
    const before = {
      'content-type': form,
      cookie: 'a=1',
      ...('headers' in changes ? changes.headers : {}),
    };
    expect(taken(structuredClone(changes))).toEqual(before);
  });

  it('never throws, as that would end the server', () => {
    for (const headers of [{}, { origin: undefined }, { 'content-type': ';' }]) {
      expect(() => taken({ headers })).not.toThrow();
      expect(() => taken({ headers, method: undefined, url: undefined })).not.toThrow();
    }
  });
});
