import { isHttpError } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';

// The route of the instance's security.txt (ADR-0017 §11); `security-txt.test.ts` tests its lines.

const get = async () => {
  try {
    return await GET({} as Parameters<typeof GET>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown;
    throw thrown;
  }
};

describe('/.well-known/security.txt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is not found while the instance has no security contact', async () => {
    vi.stubEnv('SECURITY_CONTACT', '');
    expect(await get()).toMatchObject({ status: 404 });
  });

  it('is served as plain text once it has one', async () => {
    vi.stubEnv('SECURITY_CONTACT', 'mailto:security@example.org');
    const response = await get();
    if (!(response instanceof Response)) throw new Error('Not served');
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toContain('Contact: mailto:security@example.org\n');
  });
});
