import {
  acceptInvitation,
  addAdult,
  createHousehold,
  invite,
  membership,
} from '@householdr/application';
import {
  createTestAccount,
  giveTestAccessKey,
  giveTestCalendar,
  startTestQueue,
  testSignInContext,
} from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { inLanguage } from '#lib/testing.js';
import { actions, load } from './+page.server';

// The leave page maps what a member is asked before leaving to the page, and the form that leaves
// to a redirect or a refusal (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
let queue: Awaited<ReturnType<typeof startTestQueue>>;
vi.mock('#lib/server/auth.js', () => ({ authContext: () => Promise.resolve(test.context) }));
beforeAll(async () => {
  test = await testSignInContext();
  queue = await startTestQueue(test.context.db);
});
afterAll(async () => {
  await queue.stop({ graceful: false });
  await test.close();
});

/** Ash Lane in Belgium, and Robin, its founding head, as the guard leaves them in the request. */
const founded = async () => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `robin-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  const result = await createHousehold(
    {
      db: test.context.db,
      actor: { account: accountId, twoFactor: true },
      account: { id: accountId, managed: false, guardians: [] },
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
  const member = await membership(test.context, accountId, result.householdId);
  if (!member) throw new Error('Not a member');
  return { householdId: result.householdId, member };
};

type Membership = Awaited<ReturnType<typeof founded>>;
/** The same member as the permissions would see them in another role. */
const as = (role: 'adult' | 'child', { householdId, member }: Membership) => ({
  householdId,
  member: { ...member, role },
});

const opened = async (locals: object) => {
  try {
    const request = { flags: {}, session: null, ...locals };
    return await load({ locals: request } as unknown as Parameters<typeof load>[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    throw thrown;
  }
};

/**
 * Sends the leave form, choosing `shownAs` and `successor` if given, from a page that said
 * leaving does what is `expected`; a redirect comes back as where it goes.
 */
const leave = async (locals: object, shownAs?: string, successor?: string, expected?: string) => {
  const body = new FormData();
  if (shownAs !== undefined) body.set('shownAs', shownAs);
  if (successor !== undefined) body.set('successor', successor);
  if (expected !== undefined) body.set('expected', expected);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  try {
    return await actions.default({ locals, request } as unknown as Parameters<
      typeof actions.default
    >[0]);
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return { status: thrown.status, location: thrown.location };
    throw thrown;
  }
};

describe('the leave page (ADR-0005 §4, ADR-0018 §2, §8)', () => {
  it('shows the household, the member’s name to appear under and the support line', async () => {
    const membership = await founded();
    expect(await opened({ membership })).toEqual({
      household: 'Ash Lane',
      name: 'Robin',
      // The only adult with an account.
      successors: [],
      expected: 'closes',
      hasCalendar: false,
      hasKeys: false,
      hasConnections: false,
      waitDays: null,
      support: { name: '1712', phone: '1712', website: 'https://www.1712.be' },
    });
  });

  it('names the French Community’s service to who reads it in French (ADR-0018 §8)', async () => {
    const membership = await founded();
    expect(await inLanguage('fr', () => opened({ membership }))).toMatchObject({
      support: { name: 'Écoute violences conjugales', phone: '0800 30 030' },
    });
  });

  it('says whether their calendar has an address, and whether they have access keys, which outlive the household (ADR-0041, ADR-0025)', async () => {
    const membership = await founded();
    const { db } = test.context;
    const { rows } = await db.$client.query<{ id: string }>(
      'select id from auth.accounts order by created_at desc limit 1',
    );
    const accountId = rows[0]?.id ?? '';
    const session = { id: crypto.randomUUID(), accountId, culture: 'en-BE' };
    const page = (on: boolean) =>
      opened({ membership, session, flags: { 'calendar-address': on, 'access-keys': on } });
    expect(await page(true)).toMatchObject({ hasCalendar: false, hasKeys: false });
    await giveTestAccessKey(db, accountId);
    expect(await page(true)).toMatchObject({ hasCalendar: false, hasKeys: true });
    expect(await page(true)).toMatchObject({ hasConnections: false });
    await db.$client.query(
      "update auth.access_keys set assistant = 'claude', secret_hash = null where account_id = $1",
      [accountId],
    );
    expect(await page(true)).toMatchObject({ hasKeys: true, hasConnections: true });
    await giveTestCalendar(db, accountId);
    expect(await page(true)).toMatchObject({ hasCalendar: true, hasKeys: true });
    expect(await page(false)).toMatchObject({ hasCalendar: false, hasKeys: false });
  });

  it('leaves, then goes to the account’s households, which say so', async () => {
    const membership = await founded();
    expect(await leave({ membership }, 'name', '', 'closes')).toEqual({
      status: 303,
      location: '/?left',
    });
    // Gone: the member is a former one, who can't leave again.
    expect(await opened({ membership })).toBe(403);
  });

  it('asks the last head who becomes head, and passes the role as they leave', async () => {
    const head = await founded();
    // Alex accepts an invitation to their profile, made by Robin with two factors (ADR-0010 §5).
    const context = { ...test.context, ...head, member: { ...head.member, twoFactor: true } };
    const profile = await addAdult(context, { name: 'Alex' });
    if (!profile.ok) throw new Error('No profile');
    const link = await invite(context, { member: profile.memberId });
    if (!link.ok) throw new Error('No link');
    const alexAccount = await createTestAccount(test.context.auth, {
      email: `alex-${crypto.randomUUID()}@example.org`,
      password: 'correct horse battery staple',
    });
    expect(
      await acceptInvitation({ ...test.context, queue }, alexAccount, link.token),
    ).toMatchObject({
      ok: true,
    });
    const loaded = await opened({ membership: head });
    expect(loaded).toMatchObject({ successors: [{ name: 'Alex' }] });
    const alex = typeof loaded === 'object' ? loaded.successors?.[0]?.id : undefined;
    if (!alex) throw new Error('No successor');
    // Someone who can't become head is refused, and the choices stay chosen (UI-10).
    expect(await leave({ membership: head }, 'name', crypto.randomUUID())).toMatchObject({
      status: 409,
      data: { problem: 'successor', shownAs: 'name' },
    });
    expect(await leave({ membership: head }, 'name', alex)).toEqual({
      status: 303,
      location: '/?left',
    });
  });

  it('lets the last head without an adult to pass it to leave, which closes the household', async () => {
    const head = await founded();
    // No one to pass it to: the page warns that leaving closes it (ADR-0018 §2, clarification).
    expect(await opened({ membership: head })).toMatchObject({
      successors: [],
      expected: 'closes',
      waitDays: null,
    });
    // Sent from a page opened before that was so, it asks once more, with the choice kept (UI-10).
    expect(await leave({ membership: head }, 'name', '')).toMatchObject({
      status: 409,
      data: { problem: 'changed', shownAs: 'name' },
    });
    expect(await leave({ membership: head }, 'name', '', 'closes')).toEqual({
      status: 303,
      location: '/?left',
    });
    expect(await opened({ membership: head })).toBe(403);
  });

  it('refuses what isn’t a way to be shown (CODE-12)', async () => {
    const head = await founded();
    const adult = as('adult', head);
    expect(await leave({ membership: adult }, 'nickname')).toMatchObject({
      status: 400,
      data: { problem: 'invalid', shownAs: 'nickname' },
    });
    expect(await leave({ membership: adult })).toMatchObject({
      status: 400,
      data: { problem: 'invalid', shownAs: null },
    });
  });

  it('is not for a child, who can’t leave on their own (ADR-0010 §10)', async () => {
    const membership = as('child', await founded());
    expect(await opened({ membership })).toBe(403);
    expect(await leave({ membership }, 'former member')).toBe(403);
  });

  it('is not found for anyone outside the household', async () => {
    expect(await opened({ membership: null })).toBe(404);
    expect(await leave({ membership: null }, 'name')).toBe(404);
  });
});
