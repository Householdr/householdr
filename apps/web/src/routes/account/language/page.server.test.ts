import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page maps the account's language and country to its form and back (TEST-4),
// against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, terms: null }),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(async () => {
  await test.close();
});

const on = { 'sign-in': true, 'choose-language': true };

/** A signed-in account of its own, and its address. */
const signedIn = async () => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const password = 'correct horse battery staple';
  await createTestAccount(test.context.auth, { email, password });
  const result = await signInWithPassword(
    test.context,
    { email, password },
    { address: '192.0.2.1', userAgent: null },
  );
  if (!result.ok) throw new Error(`Not signed in: ${result.error}`);
  const cookie = result.cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`);
  const { session } = await currentSession(
    test.context.auth,
    new Headers({ cookie: cookie.join('; ') }),
  );
  if (!session) throw new Error('No session');
  return { session };
};

/** What the route does, or the status or redirect it ends in. */
const outcome = async <T>(work: () => Promise<T>) => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

const opened = (locals: object, search = '') => {
  const url = new URL(`https://householdr.example.org/account/language${search}`);
  return outcome(() => load({ locals, url } as unknown as Parameters<typeof load>[0]));
};

describe('the language and country (ADR-0016 §2)', () => {
  const choose = async (locals: object, fields: Record<string, string>) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    const request = new Request('https://householdr.example.org/account/language', {
      method: 'POST',
      body,
    });
    const set = vi.fn();
    const event = { cookies: { set }, locals, request };
    const result = await outcome(() =>
      actions.default(event as unknown as Parameters<typeof actions.default>[0]),
    );
    return { result, set };
  };

  it('are saved, kept for this browser, and shown on the page that comes anew', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({
      culture: { language: 'en', country: 'BE' },
      saved: false,
    });
    const { result, set } = await choose(locals, { language: 'nl', country: 'NL', version: '1' });
    expect(result).toBe('/account/language?saved');
    expect(set).toHaveBeenCalledExactlyOnceWith('__Host-householdr.language', 'nl', {
      ...{ path: '/', httpOnly: true, secure: true, sameSite: 'lax' },
      maxAge: 31_536_000,
    });
    expect(await opened(locals, '?saved')).toMatchObject({
      culture: { language: 'nl', country: 'NL' },
      saved: true,
    });
  });

  it('stay chosen when they aren’t saved, with what they are now after a conflict', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    const wrong = await choose(locals, { language: 'fr', country: 'BE', version: '1' });
    expect(wrong.result).toEqual({
      status: 400,
      data: { language: 'fr', country: 'BE', now: null },
    });
    await choose(locals, { language: 'nl', country: 'BE', version: '1' });
    const late = await choose(locals, { language: 'en', country: 'NL', version: '1' });
    expect(late.result).toEqual({
      status: 409,
      data: { language: 'en', country: 'NL', now: { language: 'nl', country: 'BE' } },
    });
    for (const { set } of [wrong, late]) expect(set).not.toHaveBeenCalled();
  });

  it('offer French only while its flag is on, also to who had chosen it', async () => {
    const { session } = await signedIn();
    const french = { flags: { ...on, french: true }, session };
    const fields = { language: 'fr', country: 'BE', version: '1' };
    expect((await choose({ flags: on, session }, fields)).result).toMatchObject({ status: 400 });
    expect((await choose(french, fields)).result).toBe('/account/language?saved');
    expect(await opened(french)).toMatchObject({
      languages: ['en', 'nl', 'fr'],
      culture: { language: 'fr', country: 'BE' },
    });
    expect(await opened({ flags: on, session })).toMatchObject({
      languages: ['en', 'nl'],
      culture: { language: null, country: 'BE' },
    });
  });

  it('can’t be chosen while the flag is off (CODE-20), nor without signing in', async () => {
    const { session } = await signedIn();
    const fields = { language: 'nl', country: 'BE', version: '1' };
    const off = { ...on, 'choose-language': false };
    expect(await opened({ flags: off, session })).toBe(404);
    expect((await choose({ flags: off, session }, fields)).result).toBe(404);
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect((await choose({ flags: on, session: null }, fields)).result).toBe('/sign-in');
  });
});
