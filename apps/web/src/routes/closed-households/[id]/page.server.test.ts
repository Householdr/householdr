import { agreeToDeletion, createHousehold, membership } from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load as start } from '../../+page.server';
import { actions, load } from './+page.server';

// The page of a closed household maps it, and restoring it, to the page, a redirect or a refusal
// (TEST-4), against a real database (TEST-11).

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

/** Ash Lane, closed by its only head, whose account has two factors unless told otherwise. */
const closed = async (twoFactor = true) => {
  const { db, clock } = test.context;
  const accountId = await newAccount();
  const created = await createHousehold(
    {
      db,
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
  if (!created.ok) throw new Error('No household');
  const { householdId } = created;
  const member = await membership(test.context, accountId, householdId);
  if (!member) throw new Error('Not a member');
  const head = { ...member, twoFactor: true };
  const context = { db, clock, householdId, member: head, recentSignIn: true };
  expect(await agreeToDeletion(context, { step: 'start-closes' })).toMatchObject({ closed: true });
  await db.$client.query('update auth.accounts set two_factor_enabled = $1 where id = $2', [
    twoFactor,
    accountId,
  ]);
  return { id: householdId, locals: localsOf(accountId) };
};

const localsOf = (accountId: string, on = true) => ({
  flags: { onboarding: true, 'household-deletion': on },
  session: { id: 'session', accountId },
});

/** What `answer` gives; a redirect as where it goes, and an error as its status. */
const result = async (answer: () => unknown) => {
  try {
    return await answer();
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return `→ ${thrown.location}`;
    throw thrown;
  }
};

const page = (locals: object, id: string) =>
  result(() => load({ locals, params: { id } } as unknown as Parameters<typeof load>[0]));
const restore = (locals: object, id: string) =>
  result(() =>
    actions.default({ locals, params: { id } } as unknown as Parameters<typeof actions.default>[0]),
  );
const startPage = (locals: object) => {
  const url = new URL('https://householdr.example.org/');
  return result(() => start({ locals, url } as unknown as Parameters<typeof start>[0]));
};

describe('the page of a closed household (ADR-0012 §6, clarifications)', () => {
  it('restores it for its head, who finds it on the start page', async () => {
    const { id, locals } = await closed();
    const deletedOn = test.context.clock
      .now()
      .add({ hours: 14 * 24 })
      .toZonedDateTimeISO('Europe/Brussels')
      .toPlainDate()
      .toString();
    expect(await startPage(locals)).toEqual({
      households: [],
      restorable: [{ id, name: 'Ash Lane', deletedOn }],
      left: false,
      closed: false,
    });
    expect(await page(locals, id)).toEqual({
      name: 'Ash Lane',
      deletedOn,
      mayRestore: true,
      waitDays: null,
    });
    expect(await restore(locals, id)).toBe(`→ /households/${id}?restored`);
    expect(await page(locals, id)).toBe(404);
    expect(await startPage(locals)).toBe(`→ /households/${id}/setup`);
  });

  it('asks for two factors first (ADR-0010 §3)', async () => {
    const { id, locals } = await closed(false);
    expect(await page(locals, id)).toMatchObject({ mayRestore: false, waitDays: null });
    expect(await restore(locals, id)).toBe(403);
  });

  it('is not found for anyone else, and while its flag is off (CODE-20)', async () => {
    const { id, locals } = await closed();
    const other = localsOf(await newAccount());
    const off = localsOf(locals.session.accountId, false);
    for (const who of [other, off]) {
      expect(await page(who, id)).toBe(404);
      expect(await restore(who, id)).toBe(404);
      expect(await startPage(who)).toMatchObject({ households: [], restorable: [] });
    }
    expect(await page({ ...locals, session: null }, id)).toBe('→ /sign-in');
  });
});
