import { createHousehold } from '@householdr/application';
import { addTestChild, createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

// Who reads which version of how the app works (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const newAccount = () =>
  createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });

const opened = async (accountId: string | null, walkthrough = true) => {
  const session = accountId && { id: 'session', accountId };
  try {
    return await load({
      locals: { flags: { walkthrough }, session },
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

describe('how the app works (ADR-0007 §5)', () => {
  it('isn’t there while its flag is off (CODE-20)', async () => {
    expect(await opened(await newAccount(), false)).toBe(404);
  });

  it('is for whoever is signed in', async () => {
    expect(await opened(null)).toBe('/sign-in');
  });

  it('has a simpler version for a child', async () => {
    const robin = await newAccount();
    const result = await createHousehold(
      {
        db: test.context.db,
        actor: { account: robin, twoFactor: true },
        account: { id: robin, managed: false, guardians: [] },
      },
      {
        name: 'Ash Lane',
        headName: 'Robin',
        country: 'BE',
        timeZone: 'Europe/Brussels',
        language: 'en',
        weekStartDay: 1,
        adult: true,
      },
    );
    if (!result.ok) throw new Error(`No household: ${result.error}`);
    const mia = await addTestChild(test.context.db, result.householdId);
    expect(await opened(robin)).toEqual({
      ...{ child: false, homes: 1, managed: false, privacy: null, push: false },
    });
    expect(await opened(mia)).toEqual({
      ...{ child: true, homes: 1, managed: true, privacy: null, push: false },
    });
  });

  it('has the point on iPhones and iPads only where the instance offers push', async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', `B${'A'.repeat(86)}`);
    expect(await opened(await newAccount())).toMatchObject({ push: true });
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    expect(await opened(await newAccount())).toMatchObject({ push: false });
    vi.unstubAllEnvs();
  });

  it('links to the instance’s privacy policy, where it has one (ADR-0021 §5, clarification)', async () => {
    vi.stubEnv('PRIVACY_URL', 'https://householdr.example.org/privacy');
    expect(await opened(await newAccount())).toMatchObject({
      privacy: 'https://householdr.example.org/privacy',
    });
    vi.unstubAllEnvs();
  });
});
