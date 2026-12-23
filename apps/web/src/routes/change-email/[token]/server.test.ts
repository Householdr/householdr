import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

// The link to confirm a new address (ADR-0010 §1, §2) moves its token out of the address bar
// (ADR-0017 §4).

const open = () => {
  const set = vi.fn();
  const event = {
    params: { token: 'the-token' },
    cookies: { set },
  } as unknown as Parameters<typeof GET>[0];
  try {
    return { returned: GET(event), set };
  } catch (thrown) {
    return { thrown, set };
  }
};

describe('a link to confirm a new address', () => {
  it('keeps its token in a cookie for this site only, and goes to an address without it', () => {
    const { thrown, set } = open();
    expect(isRedirect(thrown) && thrown).toMatchObject({ status: 303, location: '/change-email' });
    expect(set).toHaveBeenCalledExactlyOnceWith('__Host-householdr.email-change', 'the-token', {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 30 * 60,
    });
  });
});
