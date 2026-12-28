import { accountHouseholdList } from '@householdr/application';
import { createTestAccount, testSignInContext } from '@householdr/auth/testing';
import { isActionFailure, isHttpError, isRedirect } from '@sveltejs/kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { actions, load } from './+page.server';

// Where someone with an account starts a household, mapped to the page, a redirect or a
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
/** Opens the page, on a browser where `language` was chosen before signing in, if given. */
const opened = (locals: object, language?: string) => {
  const cookies = {
    get: (name: string) => (name === '__Host-householdr.language' ? language : undefined),
  };
  return outcome(() => load({ cookies, locals } as unknown as Parameters<typeof load>[0]));
};
const sent = (
  locals: object,
  fields: Record<string, string>,
  key: string = crypto.randomUUID(),
) => {
  const body = new FormData();
  body.set('key', key);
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
  it('creates it from the form, then goes on to its setup, also next to another (ADR-0005 §1)', async () => {
    const locals = await signedIn();
    const mine = () => accountHouseholdList(test.context, locals.session.accountId);
    const page = (await opened(locals)) as { form: { key: string } };
    expect(page).toMatchObject({ form: { terms: null }, waitDays: null });
    const landed = await sent(locals, fields, page.form.key);
    const [first] = await mine();
    expect(first).toMatchObject({ name: 'Birch Court', role: 'head', settingUp: true });
    expect(landed).toBe(`→ /households/${first?.id ?? ''}/setup`);
    // The same form again leads to the same household (ADR-0019 §6).
    expect(await sent(locals, fields, page.form.key)).toBe(landed);
    expect(await mine()).toHaveLength(1);

    const again = (await opened(locals)) as typeof page;
    expect(again.form.key).not.toBe(page.form.key);
    expect(await sent(locals, { ...fields, name: 'Ash Lane' }, again.form.key)).not.toBe(landed);
    expect((await mine()).map(({ name }) => name).sort()).toEqual(['Ash Lane', 'Birch Court']);
  });

  it('starts with the account’s language, once a language can be chosen (ADR-0016 §2, CODE-20)', async () => {
    const locals = await signedIn();
    const inDutch = { ...locals, session: { ...locals.session, culture: 'nl-BE' } };
    const flags = { ...locals.flags, 'choose-language': true };
    // Also where someone chose another before signing in, on this browser.
    expect(await opened({ ...inDutch, flags }, 'en')).toMatchObject({
      languages: ['en', 'nl'],
      chosenLanguage: 'nl',
    });
    expect(await opened(inDutch, 'nl')).toMatchObject({ languages: ['en'], chosenLanguage: null });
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
