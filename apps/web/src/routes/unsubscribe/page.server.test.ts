import { isActionFailure } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testSignInContext } from '@householdr/auth/testing';
import { actions, load } from './+page.server';

// The unsubscribe page (ADR-0014 §6, clarification): what it does, before anything changes. The
// use cases themselves are tested with real tokens in the application package.

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** The page's cookies, holding `token` if given. */
const cookiesWith = (token?: string) => ({
  get: () => token,
  delete: vi.fn(),
});

const opened = (token?: string) =>
  load({ cookies: cookiesWith(token) } as unknown as Parameters<typeof load>[0]);

const pressed = async (token?: string) => {
  const cookies = cookiesWith(token);
  const result = await actions.default({ cookies } as unknown as Parameters<
    typeof actions.default
  >[0]);
  return { result, cookies };
};

describe('the unsubscribe page', () => {
  it('says a link that doesn’t work no longer does, and changes nothing', async () => {
    expect(await opened('made-up')).toEqual({ works: false });
    expect(await opened()).toEqual({ works: false });
    const { result, cookies } = await pressed('made-up');
    expect(isActionFailure(result) && result).toMatchObject({
      status: 410,
      data: { expired: true },
    });
    // The cookie goes either way.
    expect(cookies.delete).toHaveBeenCalledOnce();
  });
});
