import { isHttpError, isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { POST } from './+server';

// Choosing a language signed out (ADR-0016 §2).

const send = async (language: string, search = '', on = true, french = false) => {
  const body = new FormData();
  body.set('language', language);
  const url = new URL(`https://householdr.example.org/language${search}`);
  const set = vi.fn();
  const event = {
    cookies: { set },
    locals: { flags: { 'choose-language': on, french } },
    request: new Request(url, { method: 'POST', body }),
    url,
  };
  try {
    await POST(event as unknown as Parameters<typeof POST>[0]);
  } catch (thrown) {
    if (isRedirect(thrown)) return { to: thrown.location, set };
    if (isHttpError(thrown)) return { to: thrown.status, set };
    throw thrown;
  }
  throw new Error('It answered.');
};

describe('choosing a language before signing in', () => {
  it('keeps it for this browser and goes back to the sign-in page, with its way back', async () => {
    const { to, set } = await send('nl', '?next=/account');
    expect(to).toBe('/sign-in?next=/account');
    expect(set).toHaveBeenCalledExactlyOnceWith('__Host-householdr.language', 'nl', {
      ...{ path: '/', httpOnly: true, secure: true, sameSite: 'lax' },
      maxAge: 31_536_000,
    });
  });

  it('goes back to the page it was chosen on, with its way back', async () => {
    expect((await send('nl', '?from=/sign-up')).to).toBe('/sign-up');
    expect((await send('nl', '?from=/sign-up&next=invitation')).to).toBe(
      '/sign-up?next=invitation',
    );
    expect((await send('nl', '?from=/sign-in/device&next=/account')).to).toBe(
      '/sign-in/device?next=/account',
    );
  });

  it('goes nowhere else, whatever the address says', async () => {
    expect((await send('nl', '?next=//example.org')).to).toBe('/sign-in');
    expect((await send('nl', '?from=/sign-up&next=//example.org')).to).toBe('/sign-up');
    for (const from of ['//example.org', 'https://example.org', '/account', '/sign-up/[token]', ''])
      expect((await send('nl', `?from=${encodeURIComponent(from)}`)).to, from).toBe('/sign-in');
  });

  it('keeps French only while its flag is on (CODE-20)', async () => {
    expect((await send('fr', '', true, true)).set).toHaveBeenCalledOnce();
    expect((await send('fr')).set).not.toHaveBeenCalled();
  });

  it('refuses what isn’t a language of the app, and everything while the flag is off', async () => {
    for (const [answer, status] of [
      [await send('fr'), 400],
      [await send('nl', '', false), 404],
      [await send('nl', '?from=/sign-up', false), 404],
    ] as const) {
      expect(answer.to).toBe(status);
      expect(answer.set).not.toHaveBeenCalled();
    }
  });
});
