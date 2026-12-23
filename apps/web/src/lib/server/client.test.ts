import { describe, expect, it, vi } from 'vitest';
import { browserCookie, clientOf, keepBrowser } from './client';

const from = (cookie: string | undefined) => {
  return clientOf({
    request: new Request('https://householdr.example.org', { headers: { 'user-agent': 'Test' } }),
    cookies: { get: () => cookie } as never,
    getClientAddress: () => '192.0.2.1',
  });
};

describe('the cookie that recognises a browser (ADR-0012 §1, clarification)', () => {
  it('is made at random at the first sign-in, and kept for a year from the last', () => {
    const client = from(undefined);
    expect(client).toMatchObject({ address: '192.0.2.1', userAgent: 'Test' });
    expect(client.browser).toMatch(/^[\w-]{43}$/);
    expect(from(undefined).browser).not.toBe(client.browser);
    const set = vi.fn();
    keepBrowser({ set } as never, client);
    expect(set).toHaveBeenCalledExactlyOnceWith(browserCookie.name, client.browser, {
      ...{ path: '/', httpOnly: true, secure: true, sameSite: 'lax' },
      maxAge: 31_536_000,
    });
    expect(from(client.browser).browser).toBe(client.browser);
  });

  it('is replaced when it isn’t one of ours', () => {
    expect(from('made-up').browser).toMatch(/^[\w-]{43}$/);
  });
});
