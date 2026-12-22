import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The account page maps the account's own details to the page and its form to the use case
// (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const on = { 'sign-in': true, 'account-page': true };

/** A signed-in account of its own, and its address. */
const signedIn = async () => {
  const email = `robin-${crypto.randomUUID()}@example.org`;
  const accountId = await createTestAccount(test.context.auth, {
    email,
    password: 'correct horse battery staple',
  });
  return { session: { id: 'a-session', accountId, culture: 'en-BE' }, email };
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

const opened = (locals: object) =>
  outcome(() => load({ locals } as unknown as Parameters<typeof load>[0]));

const named = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/account', { method: 'POST', body });
  return outcome(() =>
    actions.name({ locals, request } as unknown as Parameters<typeof actions.name>[0]),
  );
};

describe('the account page (ADR-0012 §6)', () => {
  it('shows the name and e-mail address, saves a corrected name, and shows it', async () => {
    const { session, email } = await signedIn();
    const locals = { flags: on, session };
    expect(await opened(locals)).toEqual({ details: { name: 'Robin', email, version: 1 } });
    expect(await named(locals, { name: 'Robin Peeters', version: '1' })).toEqual({ saved: true });
    expect(await opened(locals)).toEqual({
      details: { name: 'Robin Peeters', email, version: 2 },
    });
  });

  it('keeps what was typed when the name is refused', async () => {
    const { session } = await signedIn();
    expect(await named({ flags: on, session }, { name: ' ', version: '1' })).toEqual({
      status: 400,
      data: { values: { name: ' ', version: 1 }, invalid: true },
    });
  });

  it('keeps the name typed at the current version, and shows the name now, after a conflict', async () => {
    const { session } = await signedIn();
    const locals = { flags: on, session };
    await named(locals, { name: 'Rob', version: '1' });
    expect(await named(locals, { name: 'Robbie', version: '1' })).toEqual({
      status: 409,
      data: { values: { name: 'Robbie', version: 2 }, conflict: 'Rob' },
    });
  });

  it('sends whoever isn’t signed in to sign in', async () => {
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await named({ flags: on, session: null }, { name: 'Rob', version: '1' })).toBe(
      '/sign-in',
    );
  });

  it.each([
    ['its flag', { 'sign-in': true, 'account-page': false }],
    ['signing in', { 'sign-in': false, 'account-page': true }],
  ])('doesn’t exist without %s (CODE-20)', async (_, flags) => {
    const { session } = await signedIn();
    expect(await opened({ flags, session })).toBe(404);
    expect(await named({ flags, session }, { name: 'Rob', version: '1' })).toBe(404);
  });
});
