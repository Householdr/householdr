import { resetLink, suspendAccount } from '@householdr/auth';
import {
  createTestAccount,
  giveTestRecoveryCodes,
  testSignInContext,
} from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page for getting back in with a recovery code (ADR-0030 §1), on a real database (TEST-11).

vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
let test: Awaited<ReturnType<typeof testSignInContext>>;
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const flags = { 'password-reset': true };

const submit = async (fields: Record<string, string>, on = flags, query = '') => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  const set = vi.fn();
  const url = new URL(`https://householdr.example.org/recovery-code${query}`);
  const event = {
    locals: { flags: on },
    url,
    request: new Request(url, { method: 'POST', body }),
    cookies: { set },
    getClientAddress: () => '192.0.2.1',
  } as unknown as Parameters<typeof actions.default>[0];
  try {
    return { returned: await actions.default(event), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

describe('the page for getting back in with a recovery code (ADR-0030 §1)', () => {
  it('isn’t there while its flag is off (CODE-20)', async () => {
    const off = { 'password-reset': false };
    const event = { locals: { flags: off } } as unknown as Parameters<typeof load>[0];
    expect(() => load(event)).toThrow(expect.objectContaining({ status: 404 }) as Error);
    const { thrown } = await submit({}, off);
    expect(isHttpError(thrown, 404)).toBe(true);
  });

  it('goes on to the page of a reset link, with the token in its cookie', async () => {
    const email = 'robin@example.org';
    const id = await createTestAccount(test.context.auth, {
      email,
      password: 'correct horse battery staple',
    });
    const [code = ''] = await giveTestRecoveryCodes(test.context, id);
    // With the page someone wanted, if any (ADR-0010 §2, clarification).
    const { thrown, set } = await submit({ email, code }, flags, '?next=/account');
    expect(isRedirect(thrown) && thrown).toMatchObject({
      status: 303,
      location: '/reset-password?next=/account',
    });
    const [[name, token]] = set.mock.calls as [[string, string]];
    expect(name).toBe('__Host-householdr.reset');
    expect(await resetLink(test.context, token)).toEqual({ email, code: null, undoes: false });
  });

  it('goes to the page that says the account is suspended, after a right code (ADR-0018 §8)', async () => {
    const email = 'alex@example.org';
    const id = await createTestAccount(test.context.auth, {
      email,
      password: 'correct horse battery staple',
    });
    const [code = ''] = await giveTestRecoveryCodes(test.context, id);
    const suspending = { email, reason: 'taken-over', caseNumber: '1' };
    await suspendAccount(test.context, suspending, { preview: false });
    const { thrown, set } = await submit({ email, code });
    expect(isRedirect(thrown) && thrown).toMatchObject({ status: 303, location: '/suspended' });
    expect(set).not.toHaveBeenCalled();
  });

  it('keeps the address and not the code, and says in whole seconds how long to wait', async () => {
    const wrong = { email: 'sam@example.org', code: 'AAAA-AAAA-AAAA-AAAA' };
    for (let i = 0; i < 6; i++) {
      const { returned, set } = await submit(wrong);
      expect(isActionFailure(returned) && returned).toMatchObject({
        status: 400,
        data: { email: wrong.email, error: 'incorrect' },
      });
      expect(JSON.stringify(returned)).not.toContain('AAAA');
      expect(set).not.toHaveBeenCalled();
    }
    const { returned } = await submit(wrong);
    expect(isActionFailure(returned) && returned).toMatchObject({
      status: 429,
      data: { email: wrong.email, error: 'wait', seconds: 1 },
    });
  });
});
