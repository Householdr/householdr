import { createHousehold, membership } from '@householdr/application';
import { addTestChild, createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as openHousehold } from '../households/[household]/+page.server';
import { load } from './+page.server';

// Who gets What's new and its marker (TEST-4, ADR-0032), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

const entry = { number: 1, date: '2027-01-31', title: 'Something', text: 'It does something.' };
const cookiesWith = (entries: object[] | undefined) => ({
  get: () => entries && JSON.stringify(entries),
});

const opened = async (accountId: string | null, entries: object[] | undefined = [entry]) => {
  try {
    return await load({
      locals: { session: accountId && { id: 'session', accountId } },
      cookies: cookiesWith(entries),
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return thrown.location;
    throw thrown;
  }
};

/** What the page of household `householdId` says of What's new to the account. */
const linked = async (accountId: string, householdId: string, entries = [entry]) => {
  const page = await openHousehold({
    locals: {
      flags: { onboarding: true },
      session: { id: 'session', accountId },
      membership: { householdId, member: await membership(test.context, accountId, householdId) },
    },
    url: new URL('https://householdr.example.org/households/x'),
    cookies: cookiesWith(entries),
  } as unknown as Parameters<typeof openHousehold>[0]);
  return page.whatsNew;
};

const founded = async () => {
  const robin = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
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
  return { robin, householdId: result.householdId };
};

describe('What’s new (ADR-0032)', () => {
  it('is for whoever is signed in', async () => {
    expect(await opened(null)).toBe('/sign-in');
  });

  it('gives an adult the entries, which takes the marker away', async () => {
    const { robin, householdId } = await founded();
    expect(await linked(robin, householdId)).toBe('unread');
    expect(await opened(robin)).toEqual({ entries: [entry] });
    expect(await linked(robin, householdId)).toBe('read');
  });

  it('has neither page nor link for a child', async () => {
    const { householdId } = await founded();
    const mia = await addTestChild(test.context.auth, test.context.db, householdId);
    expect(await opened(mia)).toBe(404);
    expect(await linked(mia, householdId)).toBeNull();
  });

  it('has neither page nor link without entries', async () => {
    const { robin, householdId } = await founded();
    expect(await opened(robin, [])).toBe(404);
    expect(await linked(robin, householdId, [])).toBeNull();
  });
});
