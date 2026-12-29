import { createHousehold } from '@householdr/application';
import { currentSession, signInWithPassword } from '@householdr/auth';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// The page maps the households the account has left to its forms and back (TEST-4),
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

const on = { 'sign-in': true };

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

const opened = (locals: object) => {
  return outcome(() => load({ locals } as unknown as Parameters<typeof load>[0]));
};

describe('the households the account has left (ADR-0018 §2, clarifications)', () => {
  const chosen = (locals: object, fields: Record<string, string>) => {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.set(key, value);
    const request = new Request('https://householdr.example.org/account/former-households', {
      method: 'POST',
      body,
    });
    return outcome(() =>
      actions.default({ locals, request } as unknown as Parameters<typeof actions.default>[0]),
    );
  };
  /** An account that has left Ash Lane, where it was Robin, and what its form sends. */
  const withLeft = async () => {
    const { session } = await signedIn();
    const { db } = test.context;
    const { accountId } = session;
    const created = await createHousehold(
      {
        db,
        actor: { account: accountId, twoFactor: true },
        account: { id: accountId, managed: false, guardians: [] },
      },
      {
        ...{ name: 'Ash Lane', headName: 'Robin', country: 'BE', timeZone: 'Europe/Brussels' },
        ...{ language: 'en', weekStartDay: 1, adult: true },
      },
    );
    if (!created.ok) throw new Error('No household');
    const household = created.householdId;
    const client = await db.$client.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('householdr.household_id', $1, true)", [household]);
      const { rows } = await client.query<{ id: string }>(
        `update members set account_id = null, former_account_id = account_id,
           left_at = '2026-10-08T09:00:00Z' returning id`,
      );
      await client.query('commit');
      const [row] = rows;
      if (!row) throw new Error('No member');
      return { session, sent: { household, member: row.id, shownAs: 'name', version: '1' } };
    } finally {
      client.release();
    }
  };

  it('are listed, and show the person as they choose', async () => {
    const { session, sent } = await withLeft();
    const locals = { flags: on, session };
    expect(await opened(locals)).toMatchObject({
      formerHouseholds: [{ household: 'Ash Lane', name: 'Robin', shownAs: 'former member' }],
    });
    expect(await chosen(locals, sent)).toEqual({
      member: sent.member,
      shownAs: 'name',
      problem: null,
      now: null,
    });
    expect(await opened(locals)).toMatchObject({ formerHouseholds: [{ shownAs: 'name' }] });
  });

  it('keep the choice sent when it is refused, with why', async () => {
    const { session, sent } = await withLeft();
    const locals = { flags: on, session };
    const refused = (status: number, problem: string, shownAs = 'name', now?: string) => ({
      status,
      data: { member: sent.member, shownAs, problem, now: now ?? null },
    });
    expect(await chosen(locals, { ...sent, shownAs: 'x' })).toEqual(refused(400, 'invalid', 'x'));
    expect(await chosen(locals, { ...sent, version: '9' })).toEqual(
      refused(409, 'conflict', 'name', 'former member'),
    );
    const other = await signedIn();
    expect(await chosen({ flags: on, session: other.session }, sent)).toEqual(
      refused(404, 'not-found'),
    );
  });

  it('can’t be changed by whoever isn’t signed in', async () => {
    const { sent } = await withLeft();
    expect(await opened({ flags: on, session: null })).toBe('/sign-in');
    expect(await chosen({ flags: on, session: null }, sent)).toBe('/sign-in');
  });
});
