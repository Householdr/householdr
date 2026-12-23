import { accountHouseholdList } from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// Where someone with an account and no household starts one, mapped to the page, a redirect or a
// refusal (TEST-4), against a real database (TEST-11).

let test: Awaited<ReturnType<typeof testSignInContext>>;
vi.mock('#lib/server/auth.js', () => ({
  authContext: () => Promise.resolve({ ...test.context, terms: null }),
}));
beforeAll(async () => {
  test = await testSignInContext();
});
afterAll(() => test.close());

/** An account's request, with two-factor on unless said otherwise. */
const signedIn = async (twoFactor = true, onboarding = true) => {
  const accountId = await createTestAccount(test.context.auth, {
    email: `alex-${crypto.randomUUID()}@example.org`,
    password: 'correct horse battery staple',
  });
  await test.context.db.$client.query(
    'update auth.accounts set two_factor_enabled = $2 where id = $1',
    [accountId, twoFactor],
  );
  return { flags: { onboarding, 'two-factor': false }, session: { id: 'session', accountId } };
};

const outcome = async (work: () => unknown) => {
  try {
    const result = await work();
    return isActionFailure(result) ? { status: result.status, data: result.data } : result;
  } catch (thrown) {
    if (isHttpError(thrown)) return thrown.status;
    if (isRedirect(thrown)) return `→ ${thrown.location}`;
    throw thrown;
  }
};
const opened = (locals: object) =>
  outcome(() => load({ locals } as unknown as Parameters<typeof load>[0]));
const sent = (locals: object, fields: Record<string, string>) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  const request = new Request('https://householdr.example.org/', { method: 'POST', body });
  return outcome(() =>
    actions.default({ locals, request } as unknown as Parameters<typeof actions.default>[0]),
  );
};

const unticked = {
  name: 'Birch Court',
  country: 'BE',
  timeZone: 'Europe/Brussels',
  language: 'en',
  weekStartDay: '1',
  headName: 'Alex',
};
const fields = { ...unticked, adult: 'on' };

describe('starting a household with an account (ADR-0018 §4)', () => {
  it('creates it from the form, then goes to the start page, as someone in a household does', async () => {
    const locals = await signedIn();
    expect(await opened(locals)).toMatchObject({ form: { terms: null }, waitDays: null });
    expect(await sent(locals, fields)).toBe('→ /');
    expect(await accountHouseholdList(test.context, locals.session.accountId)).toMatchObject([
      { name: 'Birch Court', role: 'head', settingUp: true },
    ]);
    expect(await opened(locals)).toBe('→ /');
    expect(await sent(locals, fields)).toBe('→ /households/new');
  });

  it('keeps what was entered when it is refused (UI-10)', async () => {
    const locals = await signedIn();
    expect(await sent(locals, { ...unticked, name: '' })).toEqual({
      status: 400,
      data: {
        values: { ...unticked, name: '', adult: false, terms: false },
        invalid: ['name', 'adult'],
      },
    });
  });

  it('has no form without two factors, and creates nothing then (ADR-0010 §3)', async () => {
    const locals = await signedIn(false);
    expect(await opened(locals)).toMatchObject({ form: null });
    expect(await sent(locals, fields)).toBe('→ /households/new');
    expect(await accountHouseholdList(test.context, locals.session.accountId)).toEqual([]);
  });

  it('says how many days it waits after a recovery with a code (ADR-0030 §2)', async () => {
    const locals = await signedIn();
    await test.context.db.$client.query(
      "update auth.accounts set recovered_at = $2::timestamptz, waits_until = $2::timestamptz + interval '7 days' where id = $1",
      [locals.session.accountId, test.context.clock.now().toString()],
    );
    expect(await opened(locals)).toMatchObject({ form: null, waitDays: 7 });
    expect(await sent(locals, fields)).toBe('→ /households/new');
    expect(await accountHouseholdList(test.context, locals.session.accountId)).toEqual([]);
  });

  it('needs a session, and isn’t there while onboarding is off (CODE-20)', async () => {
    const nobody = { flags: { onboarding: true }, session: null };
    const off = await signedIn(true, false);
    for (const [locals, expected] of [
      [nobody, '→ /sign-in'],
      [off, 404],
    ] as const) {
      expect(await opened(locals)).toBe(expected);
      expect(await sent(locals, fields)).toBe(expected);
    }
  });
});
