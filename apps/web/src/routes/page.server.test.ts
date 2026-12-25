import {
  agreeToDeletion,
  createHousehold,
  membership,
  startHousehold,
} from '@householdr/application';
import { managedTestAccount } from '@householdr/application/testing';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load } from './+page.server';

// Where a signed-in account starts (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, terms: null }),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

let next = 0;
const newAccount = () =>
  createTestAccount(test.context.auth, {
    email: `robin-${String(++next)}@example.org`,
    password: 'correct horse battery staple',
  });

/** A household named `name`, founded by `accountId`. */
const household = async (accountId: string, name: string) => {
  const result = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
    },
    {
      name,
      headName: 'Robin',
      country: 'BE',
      timeZone: 'Europe/Brussels',
      language: 'en',
      weekStartDay: 1,
      adult: true,
    },
  );
  if (!result.ok) throw new Error(`No household: ${result.error}`);
  return result.householdId;
};

const opened = async (accountId: string, onboarding = true, search = '') => {
  try {
    return await load({
      locals: { flags: { onboarding }, session: { id: 'session', accountId } },
      url: new URL(`https://householdr.example.org/${search}`),
    } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isRedirect(thrown)) return `→ ${thrown.location}`;
    throw thrown;
  }
};

describe('the start page (ADR-0005 §1)', () => {
  it('goes to the account’s household when it has one, where its setup resumes for a head', async () => {
    const robin = await newAccount();
    const id = await household(robin, 'Ash Lane');
    // Only the start page leads there (ADR-0007 §2, clarification).
    expect(await opened(robin)).toBe(`→ /households/${id}/setup`);
    const { db, clock } = test.context;
    const member = await membership(test.context, robin, id);
    if (!member) throw new Error('Not a member');
    const head = { db, clock, householdId: id, member: { ...member, twoFactor: true } };
    expect(await startHousehold(head, { when: 'now' })).toMatchObject({ ok: true });
    expect(await opened(robin)).toBe(`→ /households/${id}`);
  });

  it('lists the households when there are several, and none when there are none', async () => {
    const robin = await newAccount();
    const birch = await household(robin, 'Birch Court');
    const ash = await household(robin, 'Ash Lane');
    expect(await opened(robin)).toEqual({
      mayChangeChild: false,
      households: [
        { id: ash, name: 'Ash Lane', role: 'head', settingUp: true },
        { id: birch, name: 'Birch Court', role: 'head', settingUp: true },
      ],
      mayStart: true,
      restorable: [],
      left: false,
      closed: false,
    });
    expect(await opened(await newAccount())).toEqual({
      mayChangeChild: false,
      households: [],
      mayStart: true,
      restorable: [],
      left: false,
      closed: false,
    });
  });

  it('offers a child no household of their own to start (ADR-0010 §1)', async () => {
    const child = await managedTestAccount(test.context.db);
    expect(await opened(child)).toMatchObject({ households: [], mayStart: false });
  });

  it('lists the one household too while a closed one can be restored (ADR-0012 §6)', async () => {
    const robin = await newAccount();
    const ash = await household(robin, 'Ash Lane');
    const birch = await household(robin, 'Birch Court');
    const { db, clock } = test.context;
    const member = await membership(test.context, robin, birch);
    if (!member) throw new Error('Not a member');
    const head = { ...member, twoFactor: true };
    const { queue } = test.context;
    const context = { db, clock, queue, householdId: birch, member: head, recentSignIn: true };
    expect(await agreeToDeletion(context, { step: 'start-closes' })).toMatchObject({
      closed: true,
    });
    expect(await opened(robin)).toMatchObject({
      households: [{ id: ash }],
      restorable: [{ id: birch, name: 'Birch Court' }],
    });
  });

  it('says so right after leaving a household, instead of going to the one left', async () => {
    const robin = await newAccount();
    const id = await household(robin, 'Ash Lane');
    expect(await opened(robin, true, '?left')).toEqual({
      mayChangeChild: false,
      households: [{ id, name: 'Ash Lane', role: 'head', settingUp: true }],
      mayStart: true,
      restorable: [],
      left: true,
      closed: false,
    });
  });

  it('says so right after closing one, instead of going to the one left (ADR-0012 §6)', async () => {
    const robin = await newAccount();
    const id = await household(robin, 'Ash Lane');
    expect(await opened(robin, true, '?closed')).toEqual({
      mayChangeChild: false,
      households: [{ id, name: 'Ash Lane', role: 'head', settingUp: true }],
      mayStart: true,
      restorable: [],
      left: false,
      closed: true,
    });
  });

  it('is the security page until onboarding’s flag is on (CODE-20)', async () => {
    const robin = await newAccount();
    await household(robin, 'Ash Lane');
    expect(await opened(robin, false)).toBe('→ /security');
  });
});
